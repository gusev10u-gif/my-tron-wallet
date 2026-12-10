import { createHmac, randomUUID } from 'node:crypto';
import { EnergyError, type EnergyRenter } from './energy.js';

/**
 * Аренда энергии через CatFee (https://docs.catfee.io).
 * Оплата идёт с предоплаченного баланса аккаунта CatFee, кошелёк ничего не подписывает.
 * Подпись запроса: Base64(HMAC-SHA256(timestamp + METHOD + path?query, secret)).
 */
export interface CatFeeOptions {
  apiKey: string;
  apiSecret: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Сколько ждать подтверждения делегирования в сети */
  confirmTimeoutMs?: number;
  pollMs?: number;
}

/** Минимальный заказ CatFee */
export const CATFEE_MIN_ENERGY = 65_000;
const DURATION = '1h';
const QUOTE_TTL_MS = 60_000;
const BALANCE_TTL_MS = 30_000;

interface Envelope<T> { code?: number; msg?: string; sub_msg?: string; data?: T }
interface OrderData { id?: string; status?: string; confirm_status?: string; balance?: number }

const OK_STATUS = new Set(['PAYMENT_SUCCESS', 'DELEGATE_SUCCESS']);
const OK_CONFIRM = new Set(['UNCONFIRMED', 'DELEGATION_CONFIRMED']);

function userMessage(code: number, msg: string): string {
  switch (code) {
    case 201: return 'На балансе CatFee не хватает TRX. Пополните баланс CatFee или выберите «Сжечь TRX».';
    case 202: return 'Аккаунт CatFee отключён. Выберите «Сжечь TRX».';
    case 100: case 101: return 'CatFee не принял ключ API. Проверьте CATFEE_API_KEY и CATFEE_API_SECRET на сервере.';
    case 107: return 'CatFee не принимает запросы с IP сервера. Добавьте IP сервера в разрешённые в кабинете CatFee.';
    case 108: return 'Часы сервера расходятся со временем CatFee больше чем на 30 секунд.';
    case 113: case 1005: return 'CatFee сейчас не даёт цену на энергию. Повторите позже или выберите «Сжечь TRX».';
    default: return `CatFee отклонил заказ (код ${code}${msg ? `: ${msg}` : ''}). Выберите «Сжечь TRX» или повторите позже.`;
  }
}

export function catfeeSign(secret: string, timestamp: string, method: string, requestPath: string): string {
  return createHmac('sha256', secret).update(timestamp + method.toUpperCase() + requestPath).digest('base64');
}

export class CatFeeRenter implements EnergyRenter {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly quotes = new Map<number, { at: number; v: number }>();
  private balance: { at: number; v: number } | null = null;

  constructor(private readonly o: CatFeeOptions) {
    this.base = (o.baseUrl ?? 'https://api.catfee.io').replace(/\/$/, '');
    this.fetchImpl = o.fetchImpl ?? fetch;
    this.now = o.now ?? Date.now;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async call<T>(method: 'GET' | 'POST', path: string, query?: Array<[string, string]>): Promise<T> {
    const requestPath = query?.length ? `${path}?${new URLSearchParams(query).toString()}` : path;
    const timestamp = new Date(this.now()).toISOString();
    const res = await this.fetchImpl(this.base + requestPath, {
      method,
      signal: AbortSignal.timeout(15_000),
      headers: {
        'content-type': 'application/json',
        'CF-ACCESS-KEY': this.o.apiKey,
        'CF-ACCESS-SIGN': catfeeSign(this.o.apiSecret, timestamp, method, requestPath),
        'CF-ACCESS-TIMESTAMP': timestamp,
      },
    });
    const body = (await res.json().catch(() => null)) as Envelope<T> | null;
    if (!body || typeof body.code !== 'number') throw new EnergyError(`CatFee недоступен (HTTP ${res.status}). Повторите позже или выберите «Сжечь TRX».`);
    if (body.code !== 0) throw new EnergyError(userMessage(body.code, body.msg ?? body.sub_msg ?? ''), body.code);
    return body.data as T;
  }

  private quantity(energy: number): number {
    return Math.max(CATFEE_MIN_ENERGY, Math.ceil(energy));
  }

  async quoteSun(energy: number): Promise<number | null> {
    const q = this.quantity(energy);
    const hit = this.quotes.get(q);
    if (hit && this.now() - hit.at < QUOTE_TTL_MS) return hit.v;
    try {
      const v = Number(await this.call<number>('GET', '/v1/estimate', [['quantity', String(q)], ['duration', DURATION]]));
      if (!Number.isFinite(v) || v <= 0) return null;
      this.quotes.set(q, { at: this.now(), v });
      return v;
    } catch {
      return null;
    }
  }

  async balanceSun(): Promise<number | null> {
    if (this.balance && this.now() - this.balance.at < BALANCE_TTL_MS) return this.balance.v;
    try {
      const d = await this.call<{ balance?: number }>('GET', '/v1/account');
      const v = Number(d?.balance);
      if (!Number.isFinite(v)) return null;
      this.balance = { at: this.now(), v };
      return v;
    } catch {
      return null;
    }
  }

  private check(o: OrderData | undefined): OrderData {
    if (!o?.id) throw new EnergyError('CatFee не вернул номер заказа. Проверьте кабинет CatFee, прежде чем повторять.');
    if ((o.status && !OK_STATUS.has(o.status)) || (o.confirm_status && !OK_CONFIRM.has(o.confirm_status))) {
      throw new EnergyError(`CatFee не смог выдать энергию (${o.status ?? '?'} / ${o.confirm_status ?? '?'}). Выберите «Сжечь TRX» или повторите позже.`);
    }
    if (typeof o.balance === 'number') this.balance = { at: this.now(), v: o.balance };
    return o;
  }

  async rent(address: string, energy: number): Promise<{ priceSun: number }> {
    const q = this.quantity(energy);
    const priceSun = (await this.quoteSun(q)) ?? 0;
    const query: Array<[string, string]> = [
      ['quantity', String(q)],
      ['receiver', address],
      ['duration', DURATION],
      // Один и тот же номер при повторе после обрыва связи: второй заказ не создаётся и не оплачивается.
      ['client_order_id', randomUUID()],
      ['activate', 'false'],
    ];
    let order: OrderData;
    try {
      order = this.check(await this.call<OrderData>('POST', '/v1/order', query));
    } catch (e) {
      if (e instanceof EnergyError) throw e;
      order = this.check(await this.call<OrderData>('POST', '/v1/order', query));
    }
    const deadline = this.now() + (this.o.confirmTimeoutMs ?? 45_000);
    while (order.confirm_status !== 'DELEGATION_CONFIRMED') {
      if (this.now() >= deadline) {
        throw new EnergyError('Энергия оплачена, но ещё не пришла. Подождите минуту и нажмите «Повторить»: второй раз платить не придётся.');
      }
      await this.sleep(this.o.pollMs ?? 1500);
      const next = await this.call<OrderData>('GET', `/v1/order/${encodeURIComponent(order.id!)}`).catch((e) => {
        if (e instanceof EnergyError && e.code !== undefined) throw e;
        return null; // обрыв связи при опросе: пробуем ещё
      });
      if (next) order = this.check({ ...next, id: next.id ?? order.id });
    }
    return { priceSun };
  }
}

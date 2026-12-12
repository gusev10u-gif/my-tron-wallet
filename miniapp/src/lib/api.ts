import { tg } from './telegram';
import type { RefBlock, SignedTx } from './wallet';

export interface State {
  network: 'nile' | 'mainnet';
  usdtContract: string;
  explorerTx: string;
  address: string | null;
  trxLowThreshold: number;
  transferLimitUsdt: number;
}
export interface Balance {
  usdtRaw: string; trxSun: string; activated: boolean; energyPriceSun: number; typicalFeeSun: number; transfersLeft: number;
  /** Комиссия перевода с арендой энергии (sun) или null; переводов хватит с арендой */
  rentFeeSun: number | null; transfersLeftRent: number | null;
  /** Остаток предоплаченного баланса у сервиса аренды (sun), если известен */
  rentBalanceSun?: number | null;
  /** Сколько сообщений бота не удаётся доставить в Telegram дольше двух минут */
  undeliveredNotices?: number;
}
export interface Tx {
  hash: string; time: number; direction: 'in' | 'out'; counterparty: string; contactName: string | null;
  amount: string; amountRaw: string; feeSun: number | null; energyUsed: number | null;
  status: 'pending' | 'confirmed' | 'failed'; block: number | null;
  label: string | null; category: string | null; note: string | null; suspicious: boolean; failReason: string | null;
  tgSource: TgSource | null;
}
export interface TgSource { peerId: string; peerName: string; username: string | null; messageId: number; date: number; fromMe: boolean; snippet: string; link: string }
export interface Precheck {
  energy: number; feeSun: number; feeLimitSun: number; trxSun: string; usdtRaw: string;
  enoughTrx: boolean; enoughUsdt: boolean; newRecipient: boolean; recipientActivated: boolean; contactName: string | null;
  /** Цена аренды энергии на один перевод (sun) или null, если аренда сейчас недоступна */
  rentFeeSun: number | null;
  /** Адрес в белом списке (контакт с отметкой «доверенный») */
  trusted: boolean;
  /** Похож на адрес из контактов или истории, но не совпадает: возможна подмена */
  similarTo: { address: string; name: string | null } | null;
}
export interface TrxPrecheck {
  feeSun: number; trxSun: string; enough: boolean; recipientActivated: boolean; contactName: string | null; trusted: boolean;
  similarTo: { address: string; name: string | null } | null;
}
export type FeeMode = 'rent' | 'burn';
export interface Settings { transferLimitUsdt: number; feeMode: FeeMode }
export interface Peer { id: string; name: string; username: string | null }
export interface Suggestion { address: string; amount: string | null; messageId: number; date: number; fromMe: boolean; snippet: string; contactName: string | null; sentBefore: boolean }
export interface Contact { address: string; name: string; label: string | null; trusted: boolean; created_at: number }

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) { super(message); }
}

const initData = () => tg?.initData || (import.meta.env.DEV ? (import.meta.env.VITE_DEV_INIT_DATA as string | undefined) ?? '' : '');

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`./api${path}`, {
    method,
    headers: { authorization: `tma ${initData()}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, json.error ?? `HTTP ${res.status}`, json);
  return json as T;
}

export const api = {
  state: () => call<State>('GET', '/state'),
  setWallet: (address: string, replace = false) => call<{ address: string }>('POST', '/wallet', { address, replace }),
  balance: () => call<Balance>('GET', '/balance'),
  transactions: (q: Record<string, string | number | undefined> = {}) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') p.set(k, String(v));
    return call<Tx[]>('GET', `/transactions?${p}`);
  },
  updateTx: (hash: string, b: { label?: string | null; category?: string | null; note?: string | null }) =>
    call<Tx>('PATCH', `/transactions/${hash}`, b),
  contacts: () => call<Contact[]>('GET', '/contacts'),
  addContact: (address: string, name: string, extra: { label?: string | null; trusted?: boolean } = {}) =>
    call('POST', '/contacts', { address, name, ...extra }),
  deleteContact: (address: string) => call('DELETE', `/contacts/${address}`),
  settings: () => call<Settings>('GET', '/settings'),
  rate: () => call<{ usdtRub: number; updatedAt: number }>('GET', '/rate'),
  saveSettings: (b: Partial<Settings>) => call<Settings>('PATCH', '/settings', b),
  /** Арендовать энергию на свой адрес перед переводом. Возвращает, когда энергия уже начислена. */
  rentEnergy: (energy: number) => call<{ ok: true; priceSun: number }>('POST', '/energy/rent', { energy }),
  refBlock: () => call<RefBlock>('GET', '/ref-block'),
  trxPrecheck: (to: string, amountSun: bigint) => call<TrxPrecheck>('GET', `/trx/precheck?to=${to}&amount=${amountSun}`),
  trxBroadcast: (tx: SignedTx) => call<{ txID: string }>('POST', '/trx/broadcast', { tx }),
  trxStatus: (hash: string) => call<{ status: 'pending' | 'confirmed' | 'failed'; failReason?: string | null; feeSun?: number | null }>('GET', `/trx/status/${hash}`),
  precheck: (to: string, amountRaw: bigint) => call<Precheck>('GET', `/precheck?to=${to}&amount=${amountRaw}`),
  tgStatus: () => call<{ connected: boolean }>('GET', '/tg/status'),
  tgRecent: () => call<Peer[]>('GET', '/tg/recent'),
  tgSuggest: (id: string) => call<Suggestion[]>('GET', `/tg/suggest/${id}`),
  tgForwardSource: (hash: string) => call<{ ok: true }>('POST', `/transactions/${hash}/tg-forward`),
  tgTestNotice: (id: string, txId: string) => call<{ ok: true; text: string }>('POST', '/tg/test-notice', { id, txId }),
  /** Сообщение собеседнику после перевода: сумма и ссылка Tronscan на итоговую транзакцию. Текст собирает сервер. */
  tgSendTxLink: (id: string, txId: string, testTxId?: string) => call<{ ok: true; text: string }>('POST', '/tg/tx-link', { id, txId, testTxId }),
  tgSendAddress: (id: string) => call<{ ok: true }>('POST', '/tg/send-address', { id }),
  txStatus: (hash: string) => call<{ status: 'pending' | 'confirmed' | 'failed'; failReason?: string | null; feeSun?: number | null }>('GET', `/tx-status/${hash}`),
  broadcast: (tx: SignedTx, source?: { peerId: string; messageId: number }) => call<{ txID: string }>('POST', '/broadcast', { tx, source }),
  /** Файл приходит в чат с ботом: скачивание внутри Telegram WebView ненадёжно. */
  exportToChat: (format: 'csv' | 'xlsx', period: 'month' | 'year' | 'all') =>
    call<{ ok: true }>('POST', '/export/send', { format, period }),
};

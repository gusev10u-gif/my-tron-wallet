import type { Store, TxRow } from './db.js';
import type { TronClient } from './tron.js';
import { lookalikeOf, showPair } from './poisoning.js';
import { formatTrx, formatUsdt, shortAddr } from './money.js';
import type { Notifier } from './notify.js';
import { redact } from './safe-log.js';

export interface WatcherDeps {
  store: Store;
  tron: TronClient;
  usdtContract: string;
  trxLowThresholdSun: bigint;
  notify: Notifier;
  log?: (msg: string, err?: unknown) => void;
  /** Часы (для тестов) */
  now?: () => number;
}

/** Недоставленное уведомление повторяем двое суток, потом снимаем с очереди: оно уже неактуально. */
export const OUTBOX_TTL_MS = 48 * 3600_000;
/** Если сообщение ушло позже чем через столько, дописываем, на сколько оно задержалось. */
export const DELAY_NOTE_MS = 2 * 60_000;
/** Каждый опрос заново смотрит последние минуты: индексатор TronGrid иногда отдаёт перевод с опозданием. */
export const SYNC_OVERLAP_MS = 5 * 60_000;
/** Закрытый прежний адрес (приём окончен) проверяем не чаще раза в час: деньги на него приходят редко. */
export const CLOSED_SYNC_MS = 3600_000;
/** Напоминание о плановой смене адреса повторяем раз в неделю, пока адрес не сменят. */
export const ROTATE_REMIND_EVERY_MS = 7 * 86_400_000;
const DAY_MS = 86_400_000;
export const INTERNAL_NOTE = 'Перенос на новый адрес';
/** Исходящий, который подтвердился в сети, но детали по нему не удаётся получить дольше этого срока. */
const PENDING_FALLBACK_MS = 10 * 60_000;

function delayText(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 90) return `${min} мин`;
  return `${Math.round(min / 60)} ч`;
}

/** Предупреждение о входящем, похожем на подмену адреса. lookalike: знакомый адрес, под который подделан отправитель. */
export function poisonText(store: Store, from: string, amount: bigint | string, lookalike: string | null, self: string | null): string {
  const sum = `${formatUsdt(amount)} USDT`;
  if (!lookalike) {
    return (
      `⚠️ Подозрительный входящий перевод ${sum} от ${shortAddr(from)}.\n` +
      'Пустые переводы подбрасывают в историю, чтобы вы скопировали оттуда чужой адрес. Не копируйте адрес из этой операции.'
    );
  }
  const [fake, real] = showPair(from, lookalike);
  const name = store.contactName(lookalike);
  const whose = lookalike === self ? 'ваш собственный адрес' : name ? `адрес контакта «${name}»` : 'адрес, на который вы переводили';
  return (
    `⚠️ Похоже на подмену адреса: пришло ${sum} с адреса, подделанного под ${whose}.\n` +
    `Подделка: ${fake}\nНастоящий: ${real}\n` +
    'Начало и конец совпадают, середина другая. Не копируйте адрес из этой операции: перевод на него уйдёт мошеннику.'
  );
}

/**
 * Перепроверяет старые входящие по текущим правилам (после их усиления) и помечает подделки.
 * Сравнивает только с адресами, которые были знакомы на момент перевода. Возвращает текст сводки
 * для владельца или null, если ничего нового не нашлось.
 */
export function rescanSuspicious(store: Store): string | null {
  const self = store.walletAddress;
  const known = store.trustedSince();
  const knownNow = new Set(known.map((k) => k.address));
  const found: Array<{ tx: TxRow; lookalike: string }> = [];
  for (const tx of store.unflaggedIncoming()) {
    // Адрес, на который владелец сам переводил или который сам записал в контакты, подделкой не считаем.
    if (knownNow.has(tx.counterparty) || tx.counterparty === self) continue;
    const before = known.filter((k) => k.since <= tx.time).map((k) => k.address);
    if (self) before.push(self);
    const lookalike = lookalikeOf(tx.counterparty, BigInt(tx.amount_raw), before);
    if (!lookalike) continue;
    store.setSuspicious(tx.tx_hash, true);
    found.push({ tx, lookalike });
  }
  if (!found.length) return null;
  const lines = found.slice(-10).map(({ tx, lookalike }) => {
    const [fake, real] = showPair(tx.counterparty, lookalike);
    const name = store.contactName(lookalike);
    const whose = lookalike === self ? `ваш адрес ${real}` : name ? `«${name}» ${real}` : real;
    const when = new Date(tx.time).toISOString().slice(0, 16).replace('T', ' ');
    return `• ${when} UTC: ${formatUsdt(tx.amount_raw)} USDT с ${fake}, подделка под ${whose}`;
  });
  return (
    `⚠️ Перепроверил старые входящие по усиленным правилам. Похожи на подмену адреса: ${found.length}.\n\n` +
    (found.length > 10 ? `Последние 10:\n` : '') +
    lines.join('\n') +
    '\n\nВ истории они теперь помечены как подозрительные и не входят в итоги. USDT на эти адреса с этого кошелька не уходили. ' +
    'Не копируйте их из истории: перевод уйдёт мошеннику.'
  );
}

/** Опрашивает сеть: новые переводы USDT, статусы исходящих, остаток TRX. Сообщения владельцу идут через очередь. */
export class Watcher {
  private timer?: NodeJS.Timeout;
  private running = false;
  private stopped = false;
  private readonly failures = new Map<string, { count: number; message: string }>();
  /** Сообщения, которые Telegram отверг несколько раз: следующая попытка не раньше этого времени */
  private readonly retryAt = new Map<number, number>();
  /** Когда в последний раз удалось получить переводы из сети (unix мс) */
  lastSyncAt: number | null = null;
  /** Когда последний раз проверяли каждый закрытый прежний адрес */
  private readonly closedSyncAt = new Map<string, number>();

  constructor(private readonly d: WatcherDeps) {}

  private now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }

  start(intervalSec: number) {
    this.stopped = false;
    const loop = async () => {
      try {
        await this.tick();
      } finally {
        // что бы ни случилось на проходе, следующий должен состояться
        if (!this.stopped) this.timer = setTimeout(loop, intervalSec * 1000);
      }
    };
    void loop();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /**
   * Один проход. Шаги независимы: сбой одного (сеть TRON, Telegram) не отменяет остальные,
   * а уведомления сначала попадают в очередь в базе и удаляются из неё только после доставки.
   */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const { store } = this.d;
      const address = store.walletAddress;
      if (address) {
        if (await this.step('новые переводы', () => this.syncTransfers(address))) this.lastSyncAt = this.now();
        // Прежние адреса: на приёме — каждый проход, закрытые — раз в час.
        for (const w of store.listWallets()) {
          const status = store.walletStatus(w, this.now());
          if (status === 'active') continue;
          if (status === 'closed') {
            if (this.now() - (this.closedSyncAt.get(w.address) ?? 0) < CLOSED_SYNC_MS) continue;
            this.closedSyncAt.set(w.address, this.now());
          }
          await this.step(`переводы прежнего адреса ${shortAddr(w.address)}`, () => this.syncTransfers(w.address));
        }
        await this.step('статусы исходящих', () => this.checkPending());
        await this.step('остаток TRX', () => this.checkTrx(address));
        await this.step('смена адреса', () => this.checkRotation());
      }
      await this.step('отправка уведомлений', () => this.flushOutbox());
    } catch (e) {
      // сюда попадает только сбой вне шагов (например, чтение адреса из базы)
      this.d.log?.('watcher: проход прерван', e);
    } finally {
      this.running = false;
    }
  }

  /** Выполняет шаг; одинаковый сбой подряд пишет в журнал один раз, восстановление тоже отмечает. */
  private async step(name: string, fn: () => Promise<unknown>): Promise<boolean> {
    try {
      await fn();
      const f = this.failures.get(name);
      if (f) {
        this.failures.delete(name);
        this.d.log?.(`watcher: «${name}» снова работает, сбоев подряд было ${f.count}`);
      }
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const f = this.failures.get(name);
      if (!f || f.message !== message) this.d.log?.(`watcher: «${name}» не выполнено`, e);
      this.failures.set(name, { count: (f?.count ?? 0) + 1, message });
      return false;
    }
  }

  /** Подтягивает подтверждённые переводы; при первом запуске — всю историю адреса без уведомлений. */
  async syncTransfers(address: string): Promise<number> {
    const { store, tron, usdtContract } = this.d;
    const cursorKey = `cursor:${address}`;
    const cursor = store.getSetting(cursorKey);
    const initial = cursor === null;
    const since = initial ? 0 : Math.max(0, Number(cursor) - SYNC_OVERLAP_MS);
    const transfers = await tron.getTrc20Transfers(address, usdtContract, since);
    let maxTs = initial ? 0 : Number(cursor) - 1;
    let added = 0;
    const own = new Set(store.ownAddresses());
    const wallet = store.getWallet(address);
    const status = wallet ? store.walletStatus(wallet, this.now()) : 'active';
    for (const t of transfers) {
      maxTs = Math.max(maxTs, t.block_timestamp);
      if (t.token_info?.address && t.token_info.address !== usdtContract) continue; // поддельные «USDT» игнорируем
      const isOut = t.from === address;
      const isIn = t.to === address;
      if (!isOut && !isIn) continue;
      const amount = BigInt(t.value);
      const existing = store.getTx(t.transaction_id);
      if (existing) {
        // Отправленное из Mini App доводит до конца checkPending: там комиссия и сообщение «Отправлено».
        // Если детали не удаётся получить слишком долго, отмечаем подтверждение по списку переводов.
        if (existing.status === 'pending' && this.now() - t.block_timestamp > PENDING_FALLBACK_MS) {
          const to = store.contactName(existing.counterparty) ?? shortAddr(existing.counterparty);
          store.transaction(() => {
            store.updateTxChain(t.transaction_id, { status: 'confirmed', time: t.block_timestamp });
            store.outboxAdd(`✅ Отправлено ${formatUsdt(existing.amount_raw)} USDT → ${to}`, t.transaction_id, this.now());
          });
        }
        continue;
      }
      // Перенос между своими адресами: одна запись «со старого на новый», не доход и не расход.
      const internal = own.has(t.from) && own.has(t.to);
      const direction = isOut || internal ? 'out' : 'in';
      const counterparty = internal ? t.to : isOut ? t.to : t.from;
      const lookalike = direction === 'in' ? lookalikeOf(counterparty, amount, [...store.trustedAddresses(), ...own]) : null;
      const suspicious = direction === 'in' && (amount === 0n || lookalike !== null);
      // Текст готовим до записи операции: запись и постановка сообщения в очередь идут одним действием,
      // без ожидания сети между ними, иначе сбой оставил бы операцию без уведомления.
      let text: string | null = null;
      if (!initial && internal) {
        text = `🔁 Перенесено ${formatUsdt(amount)} USDT со старого адреса ${shortAddr(t.from)} на ${t.to === store.walletAddress ? 'текущий ' : ''}${shortAddr(t.to)}`;
      } else if (!initial && direction === 'in') {
        if (suspicious) {
          text = poisonText(store, counterparty, amount, lookalike, address);
        } else {
          const name = store.contactName(counterparty);
          const from = name ? `${name} (${shortAddr(counterparty)})` : shortAddr(counterparty);
          text = status === 'active'
            ? `⬇️ Получено ${formatUsdt(amount)} USDT\nОт: ${from}${await this.balanceLine(address)}`
            : `${status === 'closed' ? '⚠️' : '⬇️'} Получено ${formatUsdt(amount)} USDT на прежний адрес №${(wallet?.idx ?? 0) + 1} (${shortAddr(address)})` +
              (status === 'closed' ? ', приём на нём уже закрыт' : '') +
              `\nОт: ${from}\n\nОткройте кошелёк и нажмите «Перенести на текущий адрес». Отправителю стоит сообщить новый адрес.`;
        }
      }
      const fresh = store.transaction(() => {
        const inserted = store.insertTx({
          tx_hash: t.transaction_id,
          time: t.block_timestamp,
          direction,
          counterparty,
          amount_raw: amount.toString(),
          fee_sun: null,
          energy_used: null,
          status: 'confirmed',
          block: null,
          suspicious: suspicious ? 1 : 0,
          wallet: internal ? t.from : address,
          internal: internal ? 1 : 0,
          note: internal ? INTERNAL_NOTE : null,
        });
        if (inserted && text) store.outboxAdd(text, t.transaction_id, this.now());
        return inserted;
      });
      if (!fresh) continue;
      added++;
      // Комиссия исходящего: приятное дополнение, её сбой не должен останавливать разбор остальных переводов.
      if (direction === 'out') await this.fillOutgoingDetails(t.transaction_id).catch(() => undefined);
    }
    // +1 мс, чтобы граница не сдвигалась назад
    if (transfers.length) store.setSetting(cursorKey, String(maxTs + 1));
    else if (initial) store.setSetting(cursorKey, '0');
    return added;
  }

  /** «Баланс: …» для уведомления о входящем; если сеть не ответила, строку просто не пишем. */
  private async balanceLine(address: string): Promise<string> {
    try {
      const acc = await this.d.tron.getAccount(address, this.d.usdtContract);
      return `\nБаланс: ${formatUsdt(acc.usdtRaw)} USDT`;
    } catch {
      return '';
    }
  }

  private async fillOutgoingDetails(hash: string) {
    const info = await this.d.tron.getTxInfo(hash);
    if (!info.found) return;
    this.d.store.updateTxChain(hash, {
      status: info.success ? 'confirmed' : 'failed',
      block: info.blockNumber,
      fee_sun: info.feeSun,
      energy_used: info.energyUsage,
      time: info.blockTimestamp,
      fail_reason: info.failReason ?? null,
    });
  }

  /** Исходящие, отправленные из Mini App: ждём включения в блок. */
  async checkPending() {
    const { store, tron } = this.d;
    for (const tx of store.pendingOutgoing()) {
      const info = await tron.getTxInfo(tx.tx_hash);
      if (!info.found) {
        // транзакция с истёкшим сроком (60 с) и не попавшая в блок уже не пройдёт
        if (this.now() - tx.time > 5 * 60_000) {
          store.transaction(() => {
            store.updateTxChain(tx.tx_hash, { status: 'failed', fail_reason: 'Не попала в блок (истёк срок)' });
            store.outboxAdd(`❌ Перевод ${formatUsdt(tx.amount_raw)} USDT не прошёл: не попал в блок.`, tx.tx_hash, this.now());
          });
        }
        continue;
      }
      const to = store.contactName(tx.counterparty) ?? shortAddr(tx.counterparty);
      const text = tx.internal
        ? info.success
          ? `🔁 Перенесено ${formatUsdt(tx.amount_raw)} USDT со старого адреса ${shortAddr(tx.wallet ?? '')} на текущий ${shortAddr(tx.counterparty)}\nКомиссия: ${formatTrx(info.feeSun ?? 0)} TRX`
          : `❌ Перенос ${formatUsdt(tx.amount_raw)} USDT со старого адреса не прошёл: ${info.failReason}. Деньги остались на старом адресе, повторите перенос в кошельке.`
        : info.success
        ? `✅ Отправлено ${formatUsdt(tx.amount_raw)} USDT → ${to}\nКомиссия: ${formatTrx(info.feeSun ?? 0)} TRX`
        : `❌ Перевод ${formatUsdt(tx.amount_raw)} USDT → ${to} не прошёл: ${info.failReason}\nСписано комиссии: ${formatTrx(info.feeSun ?? 0)} TRX`;
      store.transaction(() => {
        store.updateTxChain(tx.tx_hash, {
          status: info.success ? 'confirmed' : 'failed',
          block: info.blockNumber,
          fee_sun: info.feeSun,
          energy_used: info.energyUsage,
          time: info.blockTimestamp,
          fail_reason: info.failReason ?? null,
        });
        store.outboxAdd(text, tx.tx_hash, this.now());
      });
    }
  }

  /** Напоминание, когда TRX на комиссии опускается ниже порога (один раз до пополнения). */
  async checkTrx(address: string) {
    const { store, tron, usdtContract, trxLowThresholdSun } = this.d;
    const acc = await tron.getAccount(address, usdtContract);
    const warned = store.getSetting('trx_low_warned') === '1';
    const low = acc.trxSun < trxLowThresholdSun;
    if (low && !warned && acc.usdtRaw > 0n) {
      store.transaction(() => {
        store.setSetting('trx_low_warned', '1');
        store.outboxAdd(
          `⛽ На комиссии осталось ${formatTrx(acc.trxSun)} TRX — меньше ${formatTrx(trxLowThresholdSun)}.\nПополните TRX на этот же адрес, иначе отправить USDT не получится.`,
          null,
          this.now(),
        );
      });
    } else if (!low && warned) {
      store.setSetting('trx_low_warned', '0');
    }
  }

  /**
   * Плановая смена: напоминание, когда текущему адресу исполнился выбранный срок (раз в неделю, пока не сменят),
   * и одно сообщение, когда у прежнего адреса закончился приём.
   */
  async checkRotation() {
    const { store } = this.d;
    const now = this.now();
    const wallets = store.listWallets();
    const every = Number(store.getSetting('rotate_every_days') ?? '0');
    const active = wallets.find((w) => store.walletStatus(w, now) === 'active');
    if (active && every > 0 && now - active.created_at >= every * DAY_MS) {
      const last = Number(store.getSetting(`rotate_reminded:${active.address}`) ?? '0');
      if (now - last >= ROTATE_REMIND_EVERY_MS) {
        const age = Math.floor((now - active.created_at) / DAY_MS);
        store.transaction(() => {
          store.setSetting(`rotate_reminded:${active.address}`, String(now));
          store.outboxAdd(
            `🔄 Текущему адресу ${shortAddr(active.address)} уже ${age} дн. По вашему плану (раз в ${every} дн.) его пора сменить.\n` +
              'Откройте кошелёк: «Контакты» → «Адреса кошелька» → «Сменить на новый адрес». Сид-фраза и резервная копия не меняются.',
            null,
            now,
          );
        });
      }
    }
    for (const w of wallets) {
      if (w.receive_until == null || w.receive_until > now || store.getSetting(`receive_closed:${w.address}`)) continue;
      if (w.address === store.walletAddress) continue;
      const acc = await this.d.tron.getAccount(w.address, this.d.usdtContract);
      const left = acc.usdtRaw > 0n || acc.trxSun >= 2_000_000n
        ? `\nНа нём осталось ${formatUsdt(acc.usdtRaw)} USDT и ${formatTrx(acc.trxSun)} TRX: перенесите их в кошельке («Адреса кошелька»).`
        : '';
      store.transaction(() => {
        store.setSetting(`receive_closed:${w.address}`, String(now));
        store.outboxAdd(
          `📪 Приём на прежнем адресе №${w.idx + 1} (${shortAddr(w.address)}) закончился. Если на него всё же придут деньги, бот сообщит (проверка раз в час).${left}`,
          null,
          now,
        );
      });
    }
  }

  /**
   * Отправляет всё, что накопилось в очереди. Сообщение удаляется только после успешной отправки,
   * поэтому сбой Telegram или сети его не теряет: оно уйдёт на следующем проходе.
   */
  async flushOutbox(): Promise<void> {
    const { store } = this.d;
    for (const row of store.outboxPending()) {
      const now = this.now();
      const age = now - row.created_at;
      if (age > OUTBOX_TTL_MS) {
        store.outboxDelete(row.id);
        this.retryAt.delete(row.id);
        this.d.log?.(`watcher: уведомление №${row.id} не удалось доставить за двое суток, снято с очереди (${row.last_error ?? 'причина неизвестна'})`);
        continue;
      }
      if ((this.retryAt.get(row.id) ?? 0) > now) continue;
      const late = age > DELAY_NOTE_MS ? `\n\n⏱ Сообщение задержалось на ${delayText(age)}.` : '';
      try {
        await this.d.notify(row.text + late, row.tx_hash ? { txHash: row.tx_hash } : undefined);
        store.outboxDelete(row.id);
        this.retryAt.delete(row.id);
      } catch (e) {
        store.outboxFailed(row.id, redact(e instanceof Error ? e.message : String(e)));
        if (row.attempts === 0) this.d.log?.(`watcher: уведомление №${row.id} не отправлено, повторю`, e);
        const code = (e as { error_code?: unknown } | null)?.error_code;
        // Нет связи, Telegram перегружен или просит подождать: остальные сейчас тоже не уйдут, повторим на следующем проходе.
        if (typeof code !== 'number' || code === 429 || code >= 500) break;
        // Telegram отказал именно этому сообщению: после трёх отказов подряд пробуем его раз в 10 минут и идём к следующим.
        if (row.attempts >= 2) this.retryAt.set(row.id, now + 10 * 60_000);
      }
    }
  }
}

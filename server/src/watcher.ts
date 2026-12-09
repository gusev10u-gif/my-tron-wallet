import type { Store } from './db.js';
import type { TronClient } from './tron.js';
import { isSuspiciousIncoming } from './poisoning.js';
import { formatTrx, formatUsdt, shortAddr } from './money.js';
import type { Notifier } from './notify.js';

export interface WatcherDeps {
  store: Store;
  tron: TronClient;
  usdtContract: string;
  trxLowThresholdSun: bigint;
  notify: Notifier;
  log?: (msg: string, err?: unknown) => void;
}

/** Опрашивает сеть: новые переводы USDT, статусы исходящих, остаток TRX. */
export class Watcher {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly d: WatcherDeps) {}

  start(intervalSec: number) {
    const loop = async () => {
      await this.tick();
      this.timer = setTimeout(loop, intervalSec * 1000);
    };
    void loop();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const address = this.d.store.walletAddress;
      if (!address) return;
      await this.syncTransfers(address);
      await this.checkPending();
      await this.checkTrx(address);
    } catch (e) {
      this.d.log?.('watcher tick failed', e);
    } finally {
      this.running = false;
    }
  }

  /** Подтягивает подтверждённые переводы; при первом запуске — всю историю адреса без уведомлений. */
  async syncTransfers(address: string): Promise<number> {
    const { store, tron, usdtContract } = this.d;
    const cursorKey = `cursor:${address}`;
    const cursor = store.getSetting(cursorKey);
    const initial = cursor === null;
    const since = initial ? 0 : Number(cursor);
    const transfers = await tron.getTrc20Transfers(address, usdtContract, since);
    let maxTs = since;
    let added = 0;
    for (const t of transfers) {
      maxTs = Math.max(maxTs, t.block_timestamp);
      if (t.token_info?.address && t.token_info.address !== usdtContract) continue; // поддельные «USDT» игнорируем
      const isOut = t.from === address;
      const isIn = t.to === address;
      if (!isOut && !isIn) continue;
      const amount = BigInt(t.value);
      const existing = store.getTx(t.transaction_id);
      if (existing) {
        if (existing.status === 'pending') store.updateTxChain(t.transaction_id, { status: 'confirmed', time: t.block_timestamp });
        continue;
      }
      const direction = isOut ? 'out' : 'in';
      const counterparty = isOut ? t.to : t.from;
      const suspicious = direction === 'in' && isSuspiciousIncoming(counterparty, amount, store.trustedAddresses(), address);
      const fresh = store.insertTx({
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
      });
      if (!fresh) continue;
      added++;
      if (direction === 'out') await this.fillOutgoingDetails(t.transaction_id);
      if (!initial && direction === 'in') {
        const name = store.contactName(counterparty);
        const from = name ? `${name} (${shortAddr(counterparty)})` : shortAddr(counterparty);
        const text = suspicious
          ? `⚠️ Подозрительный входящий перевод ${formatUsdt(amount)} USDT от ${from}.\nАдрес похож на один из ваших — это может быть подмена адреса. Не копируйте его из истории.`
          : `⬇️ Получено ${formatUsdt(amount)} USDT\nОт: ${from}${await this.balanceLine(address)}`;
        await this.d.notify(text, { txHash: t.transaction_id });
      }
    }
    // +1 мс, чтобы не получать последнюю запись повторно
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
        if (Date.now() - tx.time > 5 * 60_000) {
          store.updateTxChain(tx.tx_hash, { status: 'failed', fail_reason: 'Не попала в блок (истёк срок)' });
          await this.d.notify(`❌ Перевод ${formatUsdt(tx.amount_raw)} USDT не прошёл: не попал в блок.`, { txHash: tx.tx_hash });
        }
        continue;
      }
      store.updateTxChain(tx.tx_hash, {
        status: info.success ? 'confirmed' : 'failed',
        block: info.blockNumber,
        fee_sun: info.feeSun,
        energy_used: info.energyUsage,
        time: info.blockTimestamp,
        fail_reason: info.failReason ?? null,
      });
      const to = store.contactName(tx.counterparty) ?? shortAddr(tx.counterparty);
      await this.d.notify(
        info.success
          ? `✅ Отправлено ${formatUsdt(tx.amount_raw)} USDT → ${to}\nКомиссия: ${formatTrx(info.feeSun ?? 0)} TRX`
          : `❌ Перевод ${formatUsdt(tx.amount_raw)} USDT → ${to} не прошёл: ${info.failReason}\nСписано комиссии: ${formatTrx(info.feeSun ?? 0)} TRX`,
        { txHash: tx.tx_hash },
      );
    }
  }

  /** Напоминание, когда TRX на комиссии опускается ниже порога (один раз до пополнения). */
  async checkTrx(address: string) {
    const { store, tron, usdtContract, trxLowThresholdSun } = this.d;
    const acc = await tron.getAccount(address, usdtContract);
    const warned = store.getSetting('trx_low_warned') === '1';
    const low = acc.trxSun < trxLowThresholdSun;
    if (low && !warned && acc.usdtRaw > 0n) {
      store.setSetting('trx_low_warned', '1');
      await this.d.notify(
        `⛽ На комиссии осталось ${formatTrx(acc.trxSun)} TRX — меньше ${formatTrx(trxLowThresholdSun)}.\nПополните TRX на этот же адрес, иначе отправить USDT не получится.`,
      );
    } else if (!low && warned) {
      store.setSetting('trx_low_warned', '0');
    }
  }
}

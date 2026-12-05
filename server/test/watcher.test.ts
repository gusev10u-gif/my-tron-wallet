import { describe, expect, it, vi } from 'vitest';
import { Store } from '../src/db.js';
import { Watcher } from '../src/watcher.js';
import type { TronClient, Trc20Transfer } from '../src/tron.js';
import { toCsv, totals } from '../src/export.js';

const USDT = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';
const ME = 'TMeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeAA';
const FRIEND = 'TFrnd' + 'X'.repeat(25) + 'kzQ9';
const FAKE = 'TFrnd' + 'Y'.repeat(25) + 'kzQ9';
const h = (n: number) => n.toString(16).padStart(64, '0');

function fakeTron(transfers: Trc20Transfer[], trxSun = 100_000_000n) {
  return {
    getTrc20Transfers: vi.fn(async (_a: string, _c: string, min: number) => transfers.filter((t) => t.block_timestamp >= min)),
    getTxInfo: vi.fn(async () => ({ found: true, blockNumber: 7, blockTimestamp: 2000, feeSun: 6_850_000, energyUsage: 64_285, success: true })),
    getAccount: vi.fn(async () => ({ activated: true, trxSun, usdtRaw: 1n })),
  } as unknown as TronClient;
}

describe('Watcher', () => {
  it('imports history silently, then notifies about new incoming and flags poisoning', async () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', ME);
    const transfers: Trc20Transfer[] = [
      { transaction_id: h(1), block_timestamp: 1000, from: FRIEND, to: ME, value: '250000000' },
      { transaction_id: h(2), block_timestamp: 1500, from: ME, to: FRIEND, value: '100000000' },
      { transaction_id: h(9), block_timestamp: 1600, from: FRIEND, to: ME, value: '1', token_info: { address: 'TFakeTokenXXXXXXXXXXXXXXXXXXXXXXXX' } },
    ];
    const tron = fakeTron(transfers);
    const notify = vi.fn(async () => undefined);
    const w = new Watcher({ store, tron, usdtContract: USDT, trxLowThresholdSun: 15_000_000n, notify });

    await w.tick();
    expect(store.listTx()).toHaveLength(2);
    expect(notify).not.toHaveBeenCalled();
    const out = store.getTx(h(2))!;
    expect(out.fee_sun).toBe(6_850_000);
    expect(out.energy_used).toBe(64_285);

    transfers.push(
      { transaction_id: h(3), block_timestamp: 3000, from: FRIEND, to: ME, value: '5000000' },
      { transaction_id: h(4), block_timestamp: 3001, from: FAKE, to: ME, value: '10000' },
    );
    await w.tick();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(store.getTx(h(3))!.suspicious).toBe(0);
    expect(store.getTx(h(4))!.suspicious).toBe(1);
    expect((notify.mock.calls[1] as unknown as [string])[0]).toContain('Подозрительный');

    // повторный опрос ничего не дублирует
    await w.tick();
    expect(store.listTx()).toHaveLength(4);
    expect(notify).toHaveBeenCalledTimes(2);

    const t = totals(store.listTx());
    expect(t.inRaw).toBe(255_000_000n); // подозрительный не считается
    expect(t.outRaw).toBe(100_000_000n);
    const csv = toCsv(store.listTx(), 'https://nile.tronscan.org/#/transaction/', () => null);
    expect(csv).toContain('Итого получено,255.00');
  });

  it('confirms pending outgoing and warns about low TRX once', async () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', ME);
    store.setSetting(`cursor:${ME}`, '0');
    store.insertTx({ tx_hash: h(5), time: Date.now(), direction: 'out', counterparty: FRIEND, amount_raw: '1000000', fee_sun: null, energy_used: null, status: 'pending', block: null, suspicious: 0 });
    const notify = vi.fn(async () => undefined);
    const w = new Watcher({ store, tron: fakeTron([], 3_000_000n), usdtContract: USDT, trxLowThresholdSun: 15_000_000n, notify });
    await w.tick();
    expect(store.getTx(h(5))!.status).toBe('confirmed');
    expect(notify.mock.calls.map((c) => (c as unknown as [string])[0]).join('\n')).toMatch(/Отправлено[\s\S]*TRX/);
    await w.tick();
    const trxWarnings = notify.mock.calls.filter((c) => (c as unknown as [string])[0].includes('⛽'));
    expect(trxWarnings).toHaveLength(1);
  });
});

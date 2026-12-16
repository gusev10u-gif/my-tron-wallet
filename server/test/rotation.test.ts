import { describe, expect, it, vi } from 'vitest';
import { TronWeb } from 'tronweb';
import { buildApi } from '../src/api.js';
import { Store } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { signInitData } from '../src/auth.js';
import { CLOSED_SYNC_MS, Watcher } from '../src/watcher.js';
import type { TronClient, Trc20Transfer } from '../src/tron.js';

const TOKEN = '123456:TEST_TOKEN_abcdefghijklmnop';
const config = loadConfig({ BOT_TOKEN: TOKEN, OWNER_TELEGRAM_ID: '111', PUBLIC_URL: 'https://w.example.com', MINIAPP_DIST: '/nonexistent' } as NodeJS.ProcessEnv);
const H = { authorization: 'tma ' + signInitData({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 111 }) }, TOKEN) };
const USDT = config.usdtContract;
const DAY = 86_400_000;

// Адреса «из одной сид-фразы»: старый №1 и новый №2.
const oldPk = '1'.repeat(64);
const OLD = TronWeb.address.fromPrivateKey(oldPk) as string;
const NEW = TronWeb.address.fromPrivateKey('2'.repeat(64)) as string;
const STRANGER = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const offline = new TronWeb({ fullHost: 'http://127.0.0.1:1' });
const header = () => ({ ref_block_bytes: 'abcd', ref_block_hash: '0123456789abcdef', timestamp: Date.now(), expiration: Date.now() + 60_000 });
const signUsdt = async (to: string, amount: bigint) => {
  const { transaction } = await offline.transactionBuilder.triggerSmartContract(
    USDT, 'transfer(address,uint256)', { feeLimit: 30_000_000, txLocal: true, blockHeader: header() } as never,
    [{ type: 'address', value: to }, { type: 'uint256', value: amount.toString() }], OLD,
  );
  return offline.trx.sign(transaction, oldPk);
};
const signTrx = async (to: string, amount: number) => offline.trx.sign(await offline.transactionBuilder.sendTrx(to, amount, OLD, { blockHeader: header() } as never), oldPk);

function tron(over: Partial<Record<keyof TronClient, unknown>> = {}) {
  return {
    getAccount: vi.fn(async (a: string) => (a === OLD ? { activated: true, trxSun: 50_000_000n, usdtRaw: 1_000_000_000n } : { activated: false, trxSun: 0n, usdtRaw: 0n })),
    getResources: vi.fn(async () => ({ energy: 0, bandwidth: 600 })),
    getEnergyPriceSun: vi.fn(async () => 100),
    estimateTransferEnergy: vi.fn(async () => 64_285),
    broadcast: vi.fn(async () => ({ ok: true })),
    ...over,
  } as unknown as TronClient;
}

describe('плановая смена адреса: API', () => {
  it('меняет адрес только на следующий номер и показывает прежний на приёме', async () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', OLD);
    const app = await buildApi({ config, store, tron: tron() });
    const bad = await app.inject({ method: 'POST', url: '/api/wallets/rotate', headers: H, payload: { address: NEW, index: 5, receiveDays: 30 } });
    expect(bad.statusCode).toBe(409);
    const dup = await app.inject({ method: 'POST', url: '/api/wallets/rotate', headers: H, payload: { address: OLD, index: 1, receiveDays: 30 } });
    expect(dup.statusCode).toBe(409);
    const ok = await app.inject({ method: 'POST', url: '/api/wallets/rotate', headers: H, payload: { address: NEW, index: 1, receiveDays: 30 } });
    expect(ok.statusCode).toBe(200);
    const v = ok.json();
    expect(v.wallets.map((w: { address: string; status: string }) => [w.address, w.status])).toEqual([[NEW, 'active'], [OLD, 'receiving']]);
    expect((await app.inject({ url: '/api/state', headers: H })).json()).toMatchObject({ address: NEW, walletIndex: 1 });
    // на прежний свой адрес обычной отправкой платить нельзя
    const pre = await app.inject({ url: `/api/precheck?to=${OLD}&amount=1`, headers: H });
    expect(pre.statusCode).toBe(400);
  });

  it('план переноса оставляет запас TRX на приёме и учитывает активацию нового адреса', async () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', OLD);
    store.setActiveWallet(NEW, 1, Date.now() + 30 * DAY);
    const app = await buildApi({ config, store, tron: tron() });
    const p = (await app.inject({ url: `/api/sweep/plan?from=${OLD}`, headers: H })).json();
    expect(p).toMatchObject({ from: OLD, to: NEW, usdtRaw: '1000000000', toActivated: false, rentFeeSun: null });
    // 50 TRX − 5 запас − комиссия сжиганием за USDT (65 000 × 100 + 0) − 1,1 активация
    expect(BigInt(p.trxMoveSun)).toBe(50_000_000n - 5_000_000n - 6_500_000n - 1_100_000n);
    expect((await app.inject({ url: `/api/sweep/plan?from=${STRANGER}`, headers: H })).statusCode).toBe(404);
  });

  it('пропускает перенос со старого адреса только на текущий', async () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', OLD);
    store.setActiveWallet(NEW, 1, Date.now() + 30 * DAY);
    const t = tron();
    const app = await buildApi({ config, store, tron: t });
    const away = await app.inject({ method: 'POST', url: '/api/sweep/broadcast', headers: H, payload: { kind: 'usdt', tx: await signUsdt(STRANGER, 5n) } });
    expect(away.statusCode).toBe(400);
    const awayTrx = await app.inject({ method: 'POST', url: '/api/sweep/broadcast', headers: H, payload: { kind: 'trx', tx: await signTrx(STRANGER, 1_000_000) } });
    expect(awayTrx.statusCode).toBe(400);
    expect(t.broadcast).not.toHaveBeenCalled();

    const tx = await signUsdt(NEW, 1_000_000_000n);
    const ok = await app.inject({ method: 'POST', url: '/api/sweep/broadcast', headers: H, payload: { kind: 'usdt', tx } });
    expect(ok.statusCode).toBe(200);
    const row = store.getTx(ok.json().txID)!;
    expect(row).toMatchObject({ direction: 'out', counterparty: NEW, wallet: OLD, internal: 1, status: 'pending' });
    const trx = await app.inject({ method: 'POST', url: '/api/sweep/broadcast', headers: H, payload: { kind: 'trx', tx: await signTrx(NEW, 1_000_000) } });
    expect(trx.statusCode).toBe(200);
    expect(t.broadcast).toHaveBeenCalledTimes(2);
    const list = (await app.inject({ url: '/api/transactions', headers: H })).json();
    expect(list[0]).toMatchObject({ internal: true, wallet: OLD });
  });
});

describe('плановая смена адреса: наблюдатель', () => {
  const h = (n: number) => n.toString(16).padStart(64, '0');
  function fakeTron(byAddr: Record<string, Trc20Transfer[]>) {
    return {
      getTrc20Transfers: vi.fn(async (a: string, _c: string, min: number) => (byAddr[a] ?? []).filter((t) => t.block_timestamp >= min)),
      getTxInfo: vi.fn(async () => ({ found: true, blockNumber: 7, blockTimestamp: 2000, feeSun: 0, energyUsage: 64_285, success: true })),
      getAccount: vi.fn(async () => ({ activated: true, trxSun: 100_000_000n, usdtRaw: 1n })),
    } as unknown as TronClient;
  }

  it('перенос между своими — одна запись, входящий на старый адрес — особое сообщение', async () => {
    let now = 10 * DAY;
    const store = new Store(':memory:');
    store.setSetting('wallet_address', OLD);
    store.setSetting(`cursor:${OLD}`, '0');
    store.setActiveWallet(NEW, 1, now + 30 * DAY, now);
    const move: Trc20Transfer = { transaction_id: h(1), block_timestamp: now + 1000, from: OLD, to: NEW, value: '900000000' };
    const late: Trc20Transfer = { transaction_id: h(2), block_timestamp: now + 2000, from: STRANGER, to: OLD, value: '5000000' };
    const byAddr = { [OLD]: [move, late], [NEW]: [move] };
    const notify = vi.fn(async () => undefined);
    const w = new Watcher({ store, tron: fakeTron(byAddr), usdtContract: USDT, trxLowThresholdSun: 15_000_000n, notify, now: () => now });
    now += 5000;
    await w.tick();
    expect(store.listTx()).toHaveLength(2);
    expect(store.getTx(h(1))).toMatchObject({ direction: 'out', wallet: OLD, counterparty: NEW, internal: 1 });
    expect(store.getTx(h(2))).toMatchObject({ direction: 'in', wallet: OLD, internal: 0 });
    const texts = notify.mock.calls.map((c) => (c as unknown as [string])[0]);
    expect(texts.some((t) => t.startsWith('🔁 Перенесено 900'))).toBe(true);
    expect(texts.some((t) => t.includes('на прежний адрес №1') && t.includes('Перенести на текущий'))).toBe(true);
  });

  it('закрытый адрес проверяет раз в час и один раз сообщает о конце приёма; напоминает о смене', async () => {
    let now = 100 * DAY;
    const store = new Store(':memory:');
    store.setSetting('wallet_address', OLD);
    store.setSetting(`cursor:${OLD}`, '0');
    store.setActiveWallet(NEW, 1, now + DAY, now);
    store.setSetting('rotate_every_days', '30');
    const t = fakeTron({});
    const notify = vi.fn(async () => undefined);
    const w = new Watcher({ store, tron: t, usdtContract: USDT, trxLowThresholdSun: 15_000_000n, notify, now: () => now });
    const polls = () => (t.getTrc20Transfers as unknown as { mock: { calls: string[][] } }).mock.calls.filter((c) => c[0] === OLD).length;
    await w.tick();
    expect(polls()).toBe(1); // на приёме: каждый проход
    now += 2 * DAY;
    await w.tick();
    await w.tick();
    expect(polls()).toBe(2); // закрыт: второй проход подряд адрес не трогает
    now += CLOSED_SYNC_MS;
    await w.tick();
    expect(polls()).toBe(3);
    const texts = notify.mock.calls.map((c) => (c as unknown as [string])[0]);
    expect(texts.filter((x) => x.startsWith('📪'))).toHaveLength(1);
    expect(texts.some((x) => x.startsWith('🔄'))).toBe(false); // новому адресу 2 дня

    now += 30 * DAY;
    await w.tick();
    await w.tick();
    const reminders = notify.mock.calls.map((c) => (c as unknown as [string])[0]).filter((x) => x.startsWith('🔄'));
    expect(reminders).toHaveLength(1);
  });
});

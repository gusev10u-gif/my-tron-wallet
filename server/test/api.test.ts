import { describe, expect, it, vi } from 'vitest';
import { buildApi } from '../src/api.js';
import { Store } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { signInitData } from '../src/auth.js';
import type { TronClient } from '../src/tron.js';

const TOKEN = '123456:TEST_TOKEN_abcdefghijklmnop';
const config = loadConfig({ BOT_TOKEN: TOKEN, OWNER_TELEGRAM_ID: '111', PUBLIC_URL: 'https://w.example.com', MINIAPP_DIST: '/nonexistent' } as NodeJS.ProcessEnv);
const auth = (id: number) => 'tma ' + signInitData({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id }) }, TOKEN);

describe('api', () => {
  it('requires owner initData', async () => {
    const store = new Store(':memory:');
    const app = await buildApi({ config, store, tron: {} as TronClient });
    expect((await app.inject({ url: '/api/state' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/state', headers: { authorization: auth(222) } })).statusCode).toBe(401);
    const ok = await app.inject({ url: '/api/state', headers: { authorization: auth(111) } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().network).toBe('nile');
  });

  it('stores address, refuses silent replacement, rejects garbage broadcast', async () => {
    const store = new Store(':memory:');
    const broadcast = vi.fn();
    const app = await buildApi({ config, store, tron: { broadcast } as unknown as TronClient });
    const h = { authorization: auth(111) };
    expect((await app.inject({ method: 'POST', url: '/api/wallet', headers: h, payload: { address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/wallet', headers: h, payload: { address: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf' } })).statusCode).toBe(409);
    const r = await app.inject({ method: 'POST', url: '/api/broadcast', headers: h, payload: { tx: { raw_data_hex: 'zz' } } });
    expect(r.statusCode).toBe(400);
    expect(broadcast).not.toHaveBeenCalled();
  });
});

describe('export to chat', () => {
  it('sends a CSV via the bot', async () => {
    const store = new Store(':memory:');
    const sendDocument = vi.fn(async () => undefined);
    const app = await buildApi({ config, store, tron: {} as TronClient, sendDocument });
    const r = await app.inject({ method: 'POST', url: '/api/export/send', headers: { authorization: auth(111) }, payload: { format: 'csv', period: 'all' } });
    expect(r.statusCode).toBe(200);
    expect(sendDocument).toHaveBeenCalledWith(expect.any(Buffer), 'usdt-all.csv', expect.stringContaining('Операций: 0'));
  });
});

describe('tx-status', () => {
  it('reports chain status for a pending tx', async () => {
    const store = new Store(':memory:');
    const h = 'a'.repeat(64);
    store.insertTx({ tx_hash: h, time: Date.now(), direction: 'out', counterparty: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', amount_raw: '11000000', fee_sun: null, energy_used: null, status: 'pending', block: null, suspicious: 0 });
    const getTxInfo = vi.fn(async () => ({ found: true, success: true, feeSun: 6_400_000 }));
    const app = await buildApi({ config, store, tron: { getTxInfo } as unknown as TronClient });
    const r = await app.inject({ url: `/api/tx-status/${h}`, headers: { authorization: auth(111) } });
    expect(r.json()).toMatchObject({ status: 'confirmed', feeSun: 6_400_000 });
    expect((await app.inject({ url: `/api/tx-status/${'b'.repeat(64)}`, headers: { authorization: auth(111) } })).statusCode).toBe(404);
  });
});

describe('telegram routes', () => {
  it('409 when not connected; uses own address for send', async () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
    const h = { authorization: auth(111) };
    const app1 = await buildApi({ config, store, tron: {} as TronClient });
    expect((await app1.inject({ url: '/api/tg/recent', headers: h })).statusCode).toBe(409);
    const tg = { configured: true, recent: vi.fn(async () => [{ id: '5', name: 'Алексей', username: null }]), suggestions: vi.fn(async () => []), sendAddress: vi.fn(async () => undefined) };
    const app = await buildApi({ config, store, tron: {} as TronClient, tg: tg as never });
    expect((await app.inject({ url: '/api/tg/recent', headers: h })).json()[0].name).toBe('Алексей');
    await app.inject({ url: '/api/tg/suggest/5', headers: h });
    expect(tg.suggestions).toHaveBeenCalledWith('5', ['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t']);
    await app.inject({ method: 'POST', url: '/api/tg/send-address', headers: h, payload: { id: '5', address: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf' } });
    expect(tg.sendAddress).toHaveBeenCalledWith('5', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 'nile');
    expect((await app.inject({ url: '/api/tg/suggest/abc', headers: h })).statusCode).toBe(400);
  });
});

import { testNoticeText } from '../src/api.js';
describe('test notice', () => {
  it('formats the message', () => {
    expect(testNoticeText('11000000')).toBe('Проверь тест 11 USDT');
    expect(testNoticeText('11500000')).toBe('Проверь тест 11.50 USDT');
  });
  it('sends only for a known outgoing tx', async () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
    const h = 'c'.repeat(64);
    store.insertTx({ tx_hash: h, time: Date.now(), direction: 'out', counterparty: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', amount_raw: '11000000', fee_sun: null, energy_used: null, status: 'confirmed', block: 1, suspicious: 0 });
    const tg = { configured: true, recent: vi.fn(), suggestions: vi.fn(), sendAddress: vi.fn(), sendText: vi.fn(async () => undefined) };
    const app = await buildApi({ config, store, tron: {} as unknown as TronClient, tg: tg as never });
    const hdr = { authorization: auth(111) };
    expect((await app.inject({ method: 'POST', url: '/api/tg/test-notice', headers: hdr, payload: { id: '5', txId: 'd'.repeat(64) } })).statusCode).toBe(404);
    const r = await app.inject({ method: 'POST', url: '/api/tg/test-notice', headers: hdr, payload: { id: '5', txId: h } });
    expect(r.statusCode).toBe(200);
    expect(tg.sendText).toHaveBeenCalledWith('5', 'Проверь тест 11 USDT');
  });
});

describe('contacts, whitelist, settings, similar address', () => {
  const REAL = 'TPkpJvSTQZJdSdAnyzzxiKNR1aMjA96Ldv';
  const FAKE = 'TPkpJt3eTazmPmtCSqo1GNiG7rLTnK6Ldv';
  const MY = 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH';
  const h = { authorization: auth(111) };

  it('stores label and trusted, keeps them on rename', async () => {
    const store = new Store(':memory:');
    const app = await buildApi({ config, store, tron: {} as TronClient });
    await app.inject({ method: 'POST', url: '/api/contacts', headers: h, payload: { address: REAL, name: 'Сергей', label: 'Поставщик', trusted: true } });
    await app.inject({ method: 'POST', url: '/api/contacts', headers: h, payload: { address: REAL, name: 'Сергей Опт' } });
    const list = (await app.inject({ url: '/api/contacts', headers: h })).json();
    expect(list).toEqual([expect.objectContaining({ address: REAL, name: 'Сергей Опт', label: 'Поставщик', trusted: true })]);
  });

  it('reads and saves settings', async () => {
    const store = new Store(':memory:');
    const app = await buildApi({ config, store, tron: {} as TronClient });
    expect((await app.inject({ url: '/api/settings', headers: h })).json()).toEqual({ transferLimitUsdt: 1000, feeMode: 'rent' });
    const r = await app.inject({ method: 'PATCH', url: '/api/settings', headers: h, payload: { transferLimitUsdt: 500, feeMode: 'burn' } });
    expect(r.json()).toEqual({ transferLimitUsdt: 500, feeMode: 'burn' });
    expect((await app.inject({ url: '/api/state', headers: h })).json().transferLimitUsdt).toBe(500);
  });

  it('energy rental is off until a provider is connected', async () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', MY);
    const app = await buildApi({ config, store, tron: {} as TronClient });
    expect((await app.inject({ method: 'POST', url: '/api/energy/rent', headers: h, payload: { energy: 65000 } })).statusCode).toBe(501);
  });

  it('precheck flags look-alike address and whitelist', async () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', MY);
    store.upsertContact(REAL, 'Сергей', { trusted: true });
    const tron = {
      estimateTransferEnergy: async () => 64_285,
      getEnergyPriceSun: async () => 100,
      getResources: async () => ({ energy: 0, bandwidth: 0 }),
      getAccount: async () => ({ trxSun: 50_000_000n, usdtRaw: 100_000_000n, activated: true }),
    } as unknown as TronClient;
    const app = await buildApi({ config, store, tron });
    const fake = (await app.inject({ url: `/api/precheck?to=${FAKE}&amount=1000000`, headers: h })).json();
    expect(fake).toMatchObject({ trusted: false, similarTo: { address: REAL, name: 'Сергей' }, rentFeeSun: null });
    const real = (await app.inject({ url: `/api/precheck?to=${REAL}&amount=1000000`, headers: h })).json();
    expect(real).toMatchObject({ trusted: true, similarTo: null });
  });
});

describe('tx link to the payee', () => {
  it('sends "Отправил N USDT" with Tronscan link: the final transfer only, without the test', async () => {
    const store = new Store(':memory:');
    const to = 'TPkpJvSTQZJdSdAnyzzxiKNR1aMjA96Ldv';
    const row = (hash: string, amount: string) => ({ tx_hash: hash, time: Date.now(), direction: 'out' as const, counterparty: to, amount_raw: amount, fee_sun: null, energy_used: null, status: 'confirmed' as const, block: null, suspicious: 0 });
    store.insertTx(row('a'.repeat(64), '11000000'));
    store.insertTx(row('b'.repeat(64), '11989000000'));
    const tg = { configured: true, sendText: vi.fn(async () => undefined) };
    const app = await buildApi({ config, store, tron: {} as TronClient, tg: tg as never });
    const h = { authorization: auth(111) };
    const r = await app.inject({ method: 'POST', url: '/api/tg/tx-link', headers: h, payload: { id: '5', txId: 'b'.repeat(64), testTxId: 'a'.repeat(64) } });
    expect(r.statusCode).toBe(200);
    expect(tg.sendText).toHaveBeenCalledWith('5', `Отправил 11989 USDT\nhttps://nile.tronscan.org/#/transaction/${'b'.repeat(64)}`);
    const single = await app.inject({ method: 'POST', url: '/api/tg/tx-link', headers: h, payload: { id: '5', txId: 'a'.repeat(64) } });
    expect(single.json().text).toMatch(/^Отправил 11 USDT\n/);
    expect((await app.inject({ method: 'POST', url: '/api/tg/tx-link', headers: h, payload: { id: '5', txId: 'c'.repeat(64) } })).statusCode).toBe(404);
  });
});

describe('energy rental', () => {
  const A = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  const h = { authorization: auth(111) };
  const setup = async (energy: Record<string, unknown>, tron: Record<string, unknown>) => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', A);
    return buildApi({ config, store, tron: tron as unknown as TronClient, energy: energy as never });
  };

  it('rents only the missing energy and skips when the address already has enough', async () => {
    const rent = vi.fn(async () => ({ priceSun: 1_300_000 }));
    let have = 10_000;
    const app = await setup({ rent, quoteSun: async () => 1_300_000 }, { getResources: async () => ({ energy: have, bandwidth: 600 }) });
    const r1 = await app.inject({ method: 'POST', url: '/api/energy/rent', headers: h, payload: { energy: 65_000 } });
    expect(r1.json()).toEqual({ ok: true, priceSun: 1_300_000 });
    expect(rent).toHaveBeenCalledWith(A, 55_000);
    have = 65_000; // повтор после сбоя: энергия уже пришла
    const r2 = await app.inject({ method: 'POST', url: '/api/energy/rent', headers: h, payload: { energy: 65_000 } });
    expect(r2.json()).toEqual({ ok: true, priceSun: 0 });
    expect(rent).toHaveBeenCalledTimes(1);
  });

  it('shows the provider message when renting fails', async () => {
    const { EnergyError } = await import('../src/energy.js');
    const app = await setup(
      { rent: async () => { throw new EnergyError('На балансе CatFee не хватает TRX.', 201); }, quoteSun: async () => 1 },
      { getResources: async () => ({ energy: 0, bandwidth: 600 }) },
    );
    const r = await app.inject({ method: 'POST', url: '/api/energy/rent', headers: h, payload: { energy: 65_000 } });
    expect(r.statusCode).toBe(502);
    expect(r.json().error).toMatch(/CatFee/);
  });
});

describe('trx transfer', () => {
  const A = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  const TO = 'TPkpJvSTQZJdSdAnyzzxiKNR1aMjA96Ldv';
  const h = { authorization: auth(111) };

  it('prechecks fee and balance, refuses garbage', async () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', A);
    const broadcast = vi.fn();
    const tron = {
      broadcast,
      getResources: async () => ({ energy: 0, bandwidth: 600 }),
      getAccount: async (addr: string) => (addr === A ? { activated: true, trxSun: 60_000_000n, usdtRaw: 0n } : { activated: false, trxSun: 0n, usdtRaw: 0n }),
    };
    const app = await buildApi({ config, store, tron: tron as unknown as TronClient });
    const ok = await app.inject({ url: `/api/trx/precheck?to=${TO}&amount=50000000`, headers: h });
    expect(ok.json()).toMatchObject({ feeSun: 1_100_000, enough: true, recipientActivated: false, trxSun: '60000000' });
    const tooMuch = await app.inject({ url: `/api/trx/precheck?to=${TO}&amount=59500000`, headers: h });
    expect(tooMuch.json().enough).toBe(false);
    expect((await app.inject({ url: `/api/trx/precheck?to=${A}&amount=1`, headers: h })).statusCode).toBe(400);
    const bad = await app.inject({ method: 'POST', url: '/api/trx/broadcast', headers: h, payload: { tx: { raw_data_hex: 'zz' } } });
    expect(bad.statusCode).toBe(400);
    expect(broadcast).not.toHaveBeenCalled();
    expect((await app.inject({ method: 'POST', url: '/api/trx/broadcast', payload: {} })).statusCode).toBe(401);
  });
});

describe('недоставленные уведомления', () => {
  it('баланс сообщает Mini App, сколько сообщений бота застряло дольше двух минут', async () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
    const tron = {
      getAccount: async () => ({ trxSun: 50_000_000n, usdtRaw: 100_000_000n, activated: true }),
      getEnergyPriceSun: async () => 100,
    } as unknown as TronClient;
    const app = await buildApi({ config, store, tron });
    const get = async () => (await app.inject({ url: '/api/balance', headers: { authorization: auth(111) } })).json();
    expect((await get()).undeliveredNotices).toBe(0);
    const fresh = store.outboxAdd('только что, ещё не пробовали');
    const old = store.outboxAdd('старое, но ещё не пробовали', null, Date.now() - 10 * 60_000);
    expect((await get()).undeliveredNotices).toBe(0);
    store.outboxFailed(fresh, 'offline');
    store.outboxFailed(old, 'offline');
    expect((await get()).undeliveredNotices).toBe(1); // только то, что не уходит дольше двух минут
    store.outboxDelete(old);
    expect((await get()).undeliveredNotices).toBe(0);
  });
});

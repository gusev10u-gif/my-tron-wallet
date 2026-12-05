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

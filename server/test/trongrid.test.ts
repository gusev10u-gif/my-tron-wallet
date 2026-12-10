import { describe, expect, it, vi } from 'vitest';
import { TronClient, TronGridError } from '../src/tron.js';

const ADDR = 'TCqvuNP2uWhgPKYpm99mk8ZUGRzAc4LdPm';
const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const busy = () => new Response('{}', { status: 429 });

describe('TronClient rate limits', () => {
  it('retries 429 and then succeeds', async () => {
    const f = vi.fn().mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(ok({ data: [{ balance: 100_000_000, trc20: [{ [USDT]: '1000000000' }] }] }));
    const c = new TronClient('https://x', undefined, f as unknown as typeof fetch, 3, 1, 5000);
    const a = await c.getAccount(ADDR, USDT);
    expect(a).toEqual({ activated: true, trxSun: 100_000_000n, usdtRaw: 1_000_000_000n });
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('gives up with TronGridError after retries', async () => {
    const f = vi.fn().mockImplementation(async () => busy());
    const c = new TronClient('https://x', undefined, f as unknown as typeof fetch, 2, 1, 0);
    await expect(c.getAccount(ADDR, USDT)).rejects.toBeInstanceOf(TronGridError);
    expect(f).toHaveBeenCalledTimes(4); // 3 попытки /v1 + запасной запрос
  });

  it('caches account for a few seconds', async () => {
    const f = vi.fn().mockImplementation(async () => ok({ data: [] }));
    const c = new TronClient('https://x', undefined, f as unknown as typeof fetch, 0, 1, 5000);
    await c.getAccount(ADDR, USDT);
    await c.getAccount(ADDR, USDT);
    expect(f).toHaveBeenCalledTimes(1);
  });
});

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApi } from '../src/api.js';
import { Store } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { signInitData } from '../src/auth.js';

describe('error mapping with Mini App served', () => {
  it('returns 503 with a clear message, not a raw 429', async () => {
    const dist = mkdtempSync(join(tmpdir(), 'dist-'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html>');
    const TOKEN = '123456:TEST_TOKEN_abcdefghijklmnop';
    const config = loadConfig({ BOT_TOKEN: TOKEN, OWNER_TELEGRAM_ID: '111', PUBLIC_URL: 'https://x.example.com', MINIAPP_DIST: dist });
    const store = new Store(':memory:');
    store.setSetting('wallet_address', ADDR);
    const f = vi.fn().mockImplementation(async () => busy());
    const tron = new TronClient('https://x', undefined, f as unknown as typeof fetch, 0, 1, 0);
    const app = await buildApi({ config, store, tron });
    const auth = 'tma ' + signInitData({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 111 }) }, TOKEN);
    const r = await app.inject({ url: '/api/balance', headers: { authorization: auth } });
    expect(r.statusCode).toBe(503);
    expect(r.json().error).toMatch(/Сеть TRON/);
  });
});

describe('account fallback', () => {
  it('uses full-node API when /v1 is rate limited', async () => {
    const f = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/v1/')) return busy();
      if (url.endsWith('/wallet/getaccount')) return ok({ address: ADDR, balance: 5_000_000 });
      return ok({ constant_result: [(1_000_000_000n).toString(16).padStart(64, '0')] });
    });
    const c = new TronClient('https://x', 'k', f as unknown as typeof fetch, 1, 1, 0);
    expect(await c.getAccount(ADDR, USDT)).toEqual({ activated: true, trxSun: 5_000_000n, usdtRaw: 1_000_000_000n });
  });
});

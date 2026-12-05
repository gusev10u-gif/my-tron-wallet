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
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('caches account for a few seconds', async () => {
    const f = vi.fn().mockImplementation(async () => ok({ data: [] }));
    const c = new TronClient('https://x', undefined, f as unknown as typeof fetch, 0, 1, 5000);
    await c.getAccount(ADDR, USDT);
    await c.getAccount(ADDR, USDT);
    expect(f).toHaveBeenCalledTimes(1);
  });
});

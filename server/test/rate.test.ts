import { describe, expect, it, vi } from 'vitest';
import { RateService } from '../src/rate.js';

const res = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response;

describe('RateService', () => {
  it('uses CoinGecko and caches for 5 minutes', async () => {
    let t = 0;
    const f = vi.fn(async () => res({ tether: { rub: 79.6 } }));
    const s = new RateService(f as never, () => t);
    expect((await s.get()).usdtRub).toBe(79.6);
    t = 60_000;
    await s.get();
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('falls back to the CBR dollar rate, then to the last known rate', async () => {
    let t = 0;
    let down = false;
    const f = vi.fn(async (url: string) => {
      if (down) throw new Error('offline');
      return url.includes('coingecko') ? res({}, false) : res({ Valute: { USD: { Value: 81.2 } } });
    });
    const s = new RateService(f as never, () => t);
    expect(await s.get()).toMatchObject({ usdtRub: 81.2, source: 'cbr' });
    down = true; t = 10 * 60_000;
    expect((await s.get()).usdtRub).toBe(81.2);
  });

  it('throws when nothing is available', async () => {
    const s = new RateService((async () => { throw new Error('x'); }) as never);
    await expect(s.get()).rejects.toThrow();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { CatFeeRenter, catfeeSign } from '../src/catfee.js';
import { EnergyError } from '../src/energy.js';

const A = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function make(handler: (url: URL, init: RequestInit) => Response | Promise<Response>, extra = {}) {
  let t = Date.parse('2026-12-10T00:00:00.000Z');
  const calls: Array<{ url: URL; init: RequestInit }> = [];
  const fetchImpl = vi.fn(async (u: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(u));
    calls.push({ url, init: init! });
    return handler(url, init!);
  }) as unknown as typeof fetch;
  const r = new CatFeeRenter({
    apiKey: 'k', apiSecret: 's', fetchImpl, now: () => t, sleep: async (ms) => { t += ms; }, ...extra,
  });
  return { r, calls, advance: (ms: number) => { t += ms; } };
}

describe('catfee', () => {
  it('signs timestamp + METHOD + path with query (documented scheme)', () => {
    // echo -n '2026-12-10T00:00:00.000ZGET/v1/estimate?quantity=65000&duration=1h' | openssl dgst -sha256 -hmac s -binary | base64
    expect(catfeeSign('s', '2026-12-10T00:00:00.000Z', 'get', '/v1/estimate?quantity=65000&duration=1h')).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(catfeeSign('s', 't', 'GET', '/a')).not.toBe(catfeeSign('s2', 't', 'GET', '/a'));
  });

  it('quotes at least the 65 000 minimum, caches, sends auth headers', async () => {
    const { r, calls } = make(() => json({ code: 0, data: 1_300_000 }));
    expect(await r.quoteSun(31_000)).toBe(1_300_000);
    expect(await r.quoteSun(64_285)).toBe(1_300_000);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.pathname + calls[0]!.url.search).toBe('/v1/estimate?quantity=65000&duration=1h');
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h['CF-ACCESS-KEY']).toBe('k');
    expect(h['CF-ACCESS-TIMESTAMP']).toBe('2026-12-10T00:00:00.000Z');
    expect(h['CF-ACCESS-SIGN']).toBe(catfeeSign('s', '2026-12-10T00:00:00.000Z', 'GET', '/v1/estimate?quantity=65000&duration=1h'));
  });

  it('returns null quote when the provider fails', async () => {
    expect(await make(() => json({ code: 113, msg: 'no quote' })).r.quoteSun(65_000)).toBeNull();
    expect(await make(() => { throw new Error('network'); }).r.quoteSun(65_000)).toBeNull();
  });

  it('rents and waits for on-chain confirmation', async () => {
    let polls = 0;
    const { r, calls } = make((url, init) => {
      if (url.pathname === '/v1/estimate') return json({ code: 0, data: 2_600_000 });
      if (init.method === 'POST') return json({ code: 0, data: { id: 'o1', status: 'PAYMENT_SUCCESS', confirm_status: 'UNCONFIRMED', balance: 47_400_000 } });
      polls++;
      return json({ code: 0, data: { id: 'o1', status: 'DELEGATE_SUCCESS', confirm_status: polls < 2 ? 'UNCONFIRMED' : 'DELEGATION_CONFIRMED', balance: 47_400_000 } });
    });
    expect(await r.rent(A, 130_285)).toEqual({ priceSun: 2_600_000 });
    const post = calls.find((c) => c.init.method === 'POST')!.url;
    expect(post.searchParams.get('quantity')).toBe('130285');
    expect(post.searchParams.get('receiver')).toBe(A);
    expect(post.searchParams.get('duration')).toBe('1h');
    expect(post.searchParams.get('activate')).toBe('false');
    expect(post.searchParams.get('client_order_id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(polls).toBe(2);
    expect(await r.balanceSun()).toBe(47_400_000); // из ответа заказа, без лишнего запроса
  });

  it('retries a dropped order request with the same client_order_id', async () => {
    const ids: string[] = [];
    let n = 0;
    const { r } = make((url, init) => {
      if (url.pathname === '/v1/estimate') return json({ code: 0, data: 1 });
      if (init.method === 'POST') {
        ids.push(url.searchParams.get('client_order_id')!);
        if (n++ === 0) throw new TypeError('fetch failed');
        return json({ code: 0, data: { id: 'o1', status: 'DELEGATE_SUCCESS', confirm_status: 'DELEGATION_CONFIRMED' } });
      }
      throw new Error('unexpected');
    });
    await r.rent(A, 65_000);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it('explains an empty balance and does not retry business errors', async () => {
    const { r, calls } = make((url) => (url.pathname === '/v1/estimate' ? json({ code: 0, data: 1 }) : json({ code: 201, msg: 'Insufficient balance', data: null })));
    await expect(r.rent(A, 65_000)).rejects.toThrow(/баланс/i);
    await expect(r.rent(A, 65_000)).rejects.toBeInstanceOf(EnergyError);
    expect(calls.filter((c) => c.init.method === 'POST')).toHaveLength(2); // по одному на вызов
  });

  it('fails on an abnormal order status and on confirmation timeout', async () => {
    const bad = make((url, init) => {
      if (url.pathname === '/v1/estimate') return json({ code: 0, data: 1 });
      if (init.method === 'POST') return json({ code: 0, data: { id: 'o1', status: 'PAYMENT_SUCCESS', confirm_status: 'UNCONFIRMED' } });
      return json({ code: 0, data: { id: 'o1', status: 'DELEGATE_FAIL', confirm_status: 'UNCONFIRMED' } });
    });
    await expect(bad.r.rent(A, 65_000)).rejects.toThrow(/DELEGATE_FAIL/);
    const slow = make((url, init) => {
      if (url.pathname === '/v1/estimate') return json({ code: 0, data: 1 });
      return json({ code: 0, data: { id: 'o1', status: init.method === 'POST' ? 'PAYMENT_SUCCESS' : 'DELEGATE_SUCCESS', confirm_status: 'UNCONFIRMED' } });
    }, { confirmTimeoutMs: 6000 });
    await expect(slow.r.rent(A, 65_000)).rejects.toThrow(/ещё не пришла/);
  });
});

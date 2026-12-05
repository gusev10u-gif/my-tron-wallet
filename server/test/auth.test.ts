import { describe, expect, it } from 'vitest';
import { signInitData, verifyInitData } from '../src/auth.js';

const TOKEN = '123456:TEST_TOKEN_abcdefghijklmnop';
const now = 1_765_000_000;

describe('initData', () => {
  const good = signInitData({ auth_date: String(now - 10), query_id: 'AAA', user: JSON.stringify({ id: 42, first_name: 'Owner' }) }, TOKEN);
  it('accepts valid data', () => {
    expect(verifyInitData(good, TOKEN, 3600, now).id).toBe(42);
  });
  it('rejects tampered data', () => {
    const bad = good.replace('%22id%22%3A42', '%22id%22%3A43');
    expect(bad).not.toBe(good);
    expect(() => verifyInitData(bad, TOKEN, 3600, now)).toThrow();
  });
  it('rejects wrong token and expired', () => {
    expect(() => verifyInitData(good, '999:OTHER_TOKEN_xxxxxxxxxxxxxxx', 3600, now)).toThrow();
    expect(() => verifyInitData(good, TOKEN, 5, now)).toThrow('expired');
    expect(() => verifyInitData('', TOKEN, 5, now)).toThrow();
  });
});

import { describe, expect, it } from 'vitest';
import { isSuspiciousIncoming, looksLikeAddress } from '../src/poisoning.js';

const real = 'TXk8R' + 'b'.repeat(25) + 'Qw3P';
const fake = 'TXk8R' + 'a'.repeat(25) + 'Qw3P';
describe('poisoning', () => {
  it('detects look-alike addresses', () => {
    expect(looksLikeAddress(fake, real)).toBe(true);
    expect(looksLikeAddress(real, real)).toBe(false);
    expect(looksLikeAddress('TAbcdeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', real)).toBe(false);
  });
  it('flags zero transfers and look-alikes, trusts known', () => {
    expect(isSuspiciousIncoming(fake, 10_000n, [real])).toBe(true);
    expect(isSuspiciousIncoming(real, 10_000n, [real])).toBe(false);
    expect(isSuspiciousIncoming('TOtherrrrrrrrrrrrrrrrrrrrrrrrrrrrrr', 5_000_000n, [real])).toBe(false);
    expect(isSuspiciousIncoming('TOtherrrrrrrrrrrrrrrrrrrrrrrrrrrrrr', 0n, [real])).toBe(true);
  });
});

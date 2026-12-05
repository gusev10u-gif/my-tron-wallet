import { describe, expect, it } from 'vitest';
import { formatUnits, formatUsdt, parseUnits, shortAddr } from '../src/money.js';

describe('money', () => {
  it('parses and formats USDT', () => {
    expect(parseUnits('12.5')).toBe(12_500_000n);
    expect(parseUnits('0,000001')).toBe(1n);
    expect(parseUnits('100')).toBe(100_000_000n);
    expect(() => parseUnits('1.0000001')).toThrow();
    expect(() => parseUnits('-1')).toThrow();
    expect(() => parseUnits('1e5')).toThrow();
    expect(formatUsdt(12_500_000n)).toBe('12.50');
    expect(formatUsdt('1')).toBe('0.000001');
    expect(formatUnits(6_850_000, 6)).toBe('6.85');
  });
  it('shortens addresses', () => {
    expect(shortAddr('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t')).toBe('TR7NHq…gjLj6t');
  });
});

import { dbPathFor } from '../src/config.js';
describe('dbPathFor', () => {
  it('keeps nile db, separates mainnet', () => {
    expect(dbPathFor('/data/wallet.db', 'nile')).toBe('/data/wallet.db');
    expect(dbPathFor('/data/wallet.db', 'mainnet')).toBe('/data/wallet-mainnet.db');
    expect(dbPathFor(':memory:', 'mainnet')).toBe(':memory:');
  });
});

import { describe, expect, it } from 'vitest';
import { planTransfers } from '../src/lib/sendplan';

describe('planTransfers', () => {
  it('splits into test 11 + rest', () => {
    expect(planTransfers(100_000_000n)).toEqual([
      { kind: 'test', amountRaw: 11_000_000n },
      { kind: 'rest', amountRaw: 89_000_000n },
    ]);
  });
  it('single transfer when amount <= 11', () => {
    expect(planTransfers(11_000_000n)).toEqual([{ kind: 'single', amountRaw: 11_000_000n }]);
    expect(planTransfers(5_000_000n)).toEqual([{ kind: 'single', amountRaw: 5_000_000n }]);
  });
  it('11.000001 gives a tiny rest', () => {
    expect(planTransfers(11_000_001n)[1]).toEqual({ kind: 'rest', amountRaw: 1n });
  });
  it('rejects zero', () => {
    expect(() => planTransfers(0n)).toThrow();
  });
});

import { describe, expect, it } from 'vitest';
import { planTransfers } from '../src/lib/sendplan';

describe('planTransfers', () => {
  it('single transfer up to 10 000 USDT inclusive', () => {
    expect(planTransfers(5_000_000n)).toEqual([{ kind: 'single', amountRaw: 5_000_000n }]);
    expect(planTransfers(1_500_000_000n)).toEqual([{ kind: 'single', amountRaw: 1_500_000_000n }]);
    expect(planTransfers(10_000_000_000n)).toEqual([{ kind: 'single', amountRaw: 10_000_000_000n }]);
  });
  it('above 10 000: test 11 + rest', () => {
    expect(planTransfers(15_000_000_000n)).toEqual([
      { kind: 'test', amountRaw: 11_000_000n },
      { kind: 'rest', amountRaw: 14_989_000_000n },
    ]);
  });
  it('10 000.000001 splits too', () => {
    expect(planTransfers(10_000_000_001n)[1]).toEqual({ kind: 'rest', amountRaw: 9_989_000_001n });
  });
  it('rejects zero', () => {
    expect(() => planTransfers(0n)).toThrow();
  });
});

import { describe, expect, it } from 'vitest';
import { DUST_MAX_RAW, commonEnds, isSuspiciousIncoming, lookalikeOf, looksLikeAddress, showPair, similarity } from '../src/poisoning.js';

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

// Случай из боевого журнала: у подделки совпали первые 4 и последние 6 символов настоящего адреса.
// Прежнее правило требовало 4 символа после «T» и 4 в конце и такую подделку пропускало.
const payee = 'TYHF3C' + 'a'.repeat(22) + '8yVTte';
const poison = 'TYHFyU' + 'b'.repeat(22) + '8yVTte';
const mid = (head: string, tail: string, fill = 'z') => head + fill.repeat(34 - head.length - tail.length) + tail;

describe('poisoning: усиленные правила', () => {
  it('считает совпавшие символы с обоих концов', () => {
    expect(commonEnds(poison, payee)).toEqual({ head: 3, tail: 6 });
    expect(commonEnds(payee, payee).head + commonEnds(payee, payee).tail).toBe(33);
  });

  it('ловит подделку из журнала при любой сумме', () => {
    expect(similarity(poison, payee)).toBe('strong');
    expect(lookalikeOf(poison, 1_100_000n, [payee])).toBe(payee);
    expect(isSuspiciousIncoming(poison, 1_100_000n, [payee])).toBe(true);
    expect(isSuspiciousIncoming(poison, 5_000_000_000n, [payee])).toBe(true);
  });

  it('короткое совпадение считает подделкой только вместе с мелкой суммой', () => {
    const known = mid('TAbcd', 'WXYZ', 'k');
    const tail4 = mid('TQqqq', 'WXYZ'); // последние 4
    const head4 = mid('TAbcd', 'qqqq'); // первые 4 после T
    const both = mid('TAbq', 'XYZ'); // 2 в начале и 3 в конце
    for (const a of [tail4, head4, both]) {
      expect(similarity(a, known), a).toBe('weak');
      expect(isSuspiciousIncoming(a, DUST_MAX_RAW, [known]), a).toBe(true);
      expect(isSuspiciousIncoming(a, DUST_MAX_RAW + 1n, [known]), a).toBe(false);
    }
  });

  it('обычных плательщиков не трогает', () => {
    const known = [payee, mid('TAbcd', 'WXYZ', 'k'), 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'];
    for (const a of ['TL47U4' + 'c'.repeat(22) + 'kdhLo1', 'TPkpJvSTQZJdSdAnyzzxiKNR1aMjA96Ldv', mid('TAb', 'YZ'), mid('TYHq', 'tte')]) {
      expect(similarity(a, known[0]!), a).toBeNull();
      expect(isSuspiciousIncoming(a, 1n, known), a).toBe(false);
      expect(isSuspiciousIncoming(a, 171_500_000_000n, known), a).toBe(false);
    }
  });

  it('свой и знакомые адреса подделкой не считает; подделку под свой адрес ловит', () => {
    expect(isSuspiciousIncoming(payee, 1n, [payee])).toBe(false);
    expect(isSuspiciousIncoming(payee, 1n, [], payee)).toBe(false);
    expect(isSuspiciousIncoming(poison, 1n, [], payee)).toBe(true);
    // известный адрес не подозрителен, даже если похож на другой известный
    expect(lookalikeOf(poison, 1n, [payee, poison])).toBeNull();
  });

  it('показывает пару адресов так, чтобы различие было видно', () => {
    expect(showPair(poison, payee)).toEqual(['TYHFyU…bb8yVTte', 'TYHF3C…aa8yVTte']);
    // обычная запись «6…6» у этой пары одинаковая, поэтому показываем дальше совпадения
    const a = 'TYHF3Cab' + 'x'.repeat(18) + 'cd8yVTte';
    const b = 'TYHF3Cab' + 'y'.repeat(18) + 'cd8yVTte';
    const [fa, fb] = showPair(a, b);
    expect(fa).not.toBe(fb);
    expect(fa).toBe('TYHF3Cabxx…xxcd8yVTte');
    // различие в одном символе в середине: показываем адреса целиком
    const c = 'T' + 'm'.repeat(16) + 'A' + 'm'.repeat(16);
    const d = 'T' + 'm'.repeat(16) + 'B' + 'm'.repeat(16);
    expect(showPair(c, d)).toEqual([c, d]);
  });
});

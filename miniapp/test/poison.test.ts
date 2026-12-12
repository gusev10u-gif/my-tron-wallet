import { describe, expect, it } from 'vitest';
import { commonEnds, findSimilar, looksLikeAddress } from '../src/lib/poison';

// Случай из боевого журнала: совпали первые 4 и последние 6 символов.
const payee = 'TYHF3C' + 'a'.repeat(22) + '8yVTte';
const poison = 'TYHFyU' + 'b'.repeat(22) + '8yVTte';

describe('похожие адреса', () => {
  it('ловит подделку из журнала (прежнее правило «4 и 4» её пропускало)', () => {
    expect(commonEnds(poison, payee)).toEqual({ head: 3, tail: 6 });
    expect(looksLikeAddress(poison, payee)).toBe(true);
    expect(findSimilar(poison, [{ address: payee, name: 'Поставщик' }])).toEqual({ address: payee, name: 'Поставщик' });
  });

  it('свой контакт и посторонние адреса не трогает', () => {
    const contacts = [{ address: payee }, { address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' }];
    expect(findSimilar(payee, contacts)).toBeNull();
    expect(findSimilar('TL47U4' + 'c'.repeat(22) + 'kdhLo1', contacts)).toBeNull();
    expect(looksLikeAddress(payee, payee)).toBe(false);
  });

  it('правила те же, что на сервере: 4 с одного конца или 2 и 3 с двух', () => {
    const known = 'TAbcd' + 'k'.repeat(25) + 'WXYZ';
    const mk = (head: string, tail: string) => head + 'z'.repeat(34 - head.length - tail.length) + tail;
    expect(looksLikeAddress(mk('TQqqq', 'WXYZ'), known)).toBe(true);
    expect(looksLikeAddress(mk('TAbcd', 'qqqq'), known)).toBe(true);
    expect(looksLikeAddress(mk('TAbq', 'XYZ'), known)).toBe(true);
    expect(looksLikeAddress(mk('TAbcq', 'qYZ'), known)).toBe(true);
    expect(looksLikeAddress(mk('TAbq', 'qYZ'), known)).toBe(false);
    expect(looksLikeAddress(mk('TAq', 'XYZ'), known)).toBe(false);
  });
});

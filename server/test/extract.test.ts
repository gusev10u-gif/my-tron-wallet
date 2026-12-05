import { describe, expect, it } from 'vitest';
import { extractPaymentSuggestions, findAmount, type ChatMessage } from '../src/tg/extract.js';

const A = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const B = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';
const msg = (id: number, text: string, out = false): ChatMessage => ({ id, date: id * 1000, out, text });

describe('findAmount', () => {
  it('finds amounts with currency', () => {
    expect(findAmount('скинь 150 usdt пожалуйста')).toBe('150');
    expect(findAmount('Итого $1 250,50')).toBe('1250.50');
    expect(findAmount('нужно 300 долларов')).toBe('300');
    expect(findAmount('2 500 USDT до пятницы')).toBe('2500');
    expect(findAmount('позвони в 15:30')).toBeNull();
  });
  it('bare number only when not strict', () => {
    expect(findAmount('сумма 99.5', true)).toBeNull();
    expect(findAmount('сумма 99.5', false)).toBe('99.5');
  });
});

describe('extractPaymentSuggestions', () => {
  it('takes address and amount from the same message', () => {
    const r = extractPaymentSuggestions([msg(1, 'привет'), msg(2, `кидай 120 USDT на ${A}`)]);
    expect(r[0]).toMatchObject({ address: A, amount: '120', messageId: 2 });
  });
  it('takes amount from a neighbour message', () => {
    const r = extractPaymentSuggestions([msg(1, 'с тебя 75$'), msg(2, A), msg(3, 'спасибо')]);
    expect(r[0]).toMatchObject({ address: A, amount: '75' });
  });
  it('newest first, deduplicated, excludes own address', () => {
    const r = extractPaymentSuggestions([msg(1, `${B} 10 usdt`), msg(2, `${A} 20 usdt`), msg(3, `снова ${A}`), msg(4, `мой ${'TMe' + 'e'.repeat(31)}`)], ['TMe' + 'e'.repeat(31)]);
    expect(r.map((x) => x.address)).toEqual([A, B]);
    expect(r[0]!.messageId).toBe(3);
  });
  it('no address → nothing', () => {
    expect(extractPaymentSuggestions([msg(1, '100 usdt')])).toEqual([]);
  });
});

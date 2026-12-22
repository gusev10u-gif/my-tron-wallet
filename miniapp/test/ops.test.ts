import { describe, expect, it } from 'vitest';
import type { Contact, Peer, Suggestion, Tx } from '../src/lib/api';
import { byDay, categories, dayTitle, groupOps, needsNote, opHashes, periods, totals } from '../src/lib/ops';
import { freshSuggestion, mergePayees } from '../src/lib/payees';

const H = 3600_000;
const NOW = new Date(2026, 11, 22, 12).getTime();
let n = 0;
const tx = (o: Partial<Tx>): Tx => ({
  hash: String(++n), time: NOW, direction: 'out', counterparty: 'A', contactName: null, amount: '', amountRaw: '11000000',
  feeSun: null, energyUsed: null, status: 'confirmed', block: 1, label: null, category: null, note: 'x', suspicious: false, failReason: null, tgSource: null, ...o,
});

describe('groupOps: тест и остаток одной операцией', () => {
  it('merges the test with the next transfer to the same address', () => {
    const rest = tx({ amountRaw: '4189000000', time: NOW });
    const test = tx({ time: NOW - H });
    const [o, ...more] = groupOps([rest, test]);
    expect(more).toHaveLength(0);
    expect(o).toMatchObject({ key: rest.hash, amountRaw: 4_200_000_000n });
    expect(opHashes(o!)).toEqual([rest.hash, test.hash]);
  });
  it('keeps them apart: other address, a day later, failed, incoming, smaller, or already paired', () => {
    const cases: Array<[Partial<Tx>, Partial<Tx>]> = [
      [{ amountRaw: '4189000000', counterparty: 'B' }, {}],
      [{ amountRaw: '4189000000' }, { time: NOW - 25 * H }],
      [{ amountRaw: '4189000000' }, { status: 'failed', time: NOW - H }],
      [{ amountRaw: '4189000000', status: 'failed' }, { time: NOW - H }],
      [{ amountRaw: '4189000000' }, { direction: 'in', time: NOW - H }],
      [{ amountRaw: '5000000' }, { time: NOW - H }],
    ];
    for (const [a, b] of cases) expect(groupOps([tx(a), tx(b)])).toHaveLength(2);
    // второй перевод за день на тот же адрес тестом не считается
    expect(groupOps([tx({ amountRaw: '900000000' }), tx({ amountRaw: '4189000000', time: NOW - H }), tx({ time: NOW - 2 * H })]).map((o) => o.amountRaw)).toEqual([900_000_000n, 4_200_000_000n]);
  });
  it('grouping does not change totals; failed, suspicious and internal are left out', () => {
    const list = [tx({ amountRaw: '4189000000' }), tx({ time: NOW - H }), tx({ direction: 'in', amountRaw: '5000000' }), tx({ status: 'failed', amountRaw: '7000000' }), tx({ direction: 'in', suspicious: true, amountRaw: '1' }), tx({ internal: true, amountRaw: '9000000' })];
    expect(totals(list)).toEqual({ inRaw: 5_000_000n, outRaw: 4_200_000_000n });
  });
  it('asks for a comment when either part has none', () => {
    const op = (a: Partial<Tx>, b: Partial<Tx>) => groupOps([tx({ amountRaw: '4189000000', ...a }), tx({ time: NOW - H, ...b })])[0]!;
    expect(needsNote(op({}, {}))).toBe(false);
    expect(needsNote(op({ note: null }, {}))).toBe(true);
    expect(needsNote(op({}, { note: ' ' }))).toBe(true);
    expect(needsNote(groupOps([tx({ note: null, suspicious: true })])[0]!)).toBe(false);
  });
});

describe('days and periods', () => {
  it('groups by local day with readable titles', () => {
    const days = byDay(groupOps([tx({ time: NOW }), tx({ time: NOW - 2 * H, counterparty: 'B' }), tx({ time: NOW - 24 * H, counterparty: 'C' })]));
    expect(days.map((d) => d.ops.length)).toEqual([2, 1]);
    expect(dayTitle(NOW, NOW)).toBe('Сегодня');
    expect(dayTitle(NOW - 24 * H, NOW)).toBe('Вчера');
    expect(dayTitle(new Date(2026, 11, 19).getTime(), NOW)).toBe('19 декабря');
    expect(dayTitle(new Date(2025, 11, 19).getTime(), NOW)).toBe('19 декабря 2025');
  });
  it('lists 12 adjacent months, then the year and all time', () => {
    const p = periods(new Date(NOW));
    expect(p).toHaveLength(14);
    expect(p[0]).toMatchObject({ title: 'Декабрь', from: new Date(2026, 11, 1).getTime(), to: new Date(2027, 0, 1).getTime() });
    for (let i = 1; i < 12; i++) expect(p[i]!.to).toBe(p[i - 1]!.from);
    expect(periods(new Date(2026, 0, 31))[1]!.title).toBe('Декабрь 2025');
  });
  it('offers own categories first', () => {
    expect(categories([tx({ category: 'Аренда' }), tx({ category: 'Долг' }), tx({ category: 'Аренда' })])).toEqual(['Аренда', 'Долг', 'Закупка', 'Услуги', 'Личное']);
  });
});

describe('«Кому»: контакты и чаты одним списком', () => {
  const REAL = 'TPkpJvSTQZJdSdAnyzzxiKNR1aMjA96Ldv', FAKE = 'TPkpJt3eTazmPmtCSqo1GNiG7rLTnK6Ldv';
  const c: Contact = { address: REAL, name: 'Сергей Опт', label: null, trusted: true, created_at: 0 };
  const p = (id: string, name: string): Peer => ({ id, name, username: null });
  const s = (address: string, date = NOW): Suggestion => ({ address, amount: null, messageId: 1, date, fromMe: false, snippet: '', contactName: null, sentBefore: false });
  it('merges a chat with a contact only when it is the same person', () => {
    expect(mergePayees([c], [p('1', 'Сергей Опт')], {})).toHaveLength(1);
    expect(mergePayees([c], [p('1', 'Сергей Петров')], { 1: [s(REAL)] })).toHaveLength(1);
    // адрес Сергея переслали в чат с Мариной: сообщение о переводе ей уйти не должно
    expect(mergePayees([c], [p('2', 'Марина')], { 2: [s(REAL)] })).toHaveLength(2);
    // то же имя, но в чате другой адрес: пусть владелец увидит обе строки
    expect(mergePayees([c], [p('1', 'Сергей Опт')], { 1: [s(FAKE)] })).toHaveLength(2);
  });
  it('never puts a look-alike address into the top suggestion', () => {
    const peers = [p('1', 'Сергей Опт'), p('2', 'Марина')];
    expect(freshSuggestion(peers, { 1: [s(REAL, NOW - H)], 2: [s(FAKE)] }, [c], NOW)?.s.address).toBe(REAL);
    expect(freshSuggestion(peers, { 1: [s(REAL, NOW - 72 * H)] }, [c], NOW)).toBeNull();
  });
});

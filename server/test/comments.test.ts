import { describe, expect, it } from 'vitest';
import { Store } from '../src/db.js';

const base = { counterparty: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', amount_raw: '1000000', fee_sun: null, energy_used: null, block: null };

describe('uncommented payments', () => {
  it('lists only real payments without a note', () => {
    const s = new Store(':memory:');
    s.insertTx({ ...base, tx_hash: 'a'.repeat(64), time: 1, direction: 'in', status: 'confirmed', suspicious: 0 });
    s.insertTx({ ...base, tx_hash: 'b'.repeat(64), time: 2, direction: 'out', status: 'pending', suspicious: 0 });
    s.insertTx({ ...base, tx_hash: 'c'.repeat(64), time: 3, direction: 'in', status: 'confirmed', suspicious: 1 });
    s.insertTx({ ...base, tx_hash: 'd'.repeat(64), time: 4, direction: 'out', status: 'failed', suspicious: 0 });
    expect(s.listTx({ uncommented: true }).map((t) => t.tx_hash[0])).toEqual(['b', 'a']);
    s.updateTxNotes('a'.repeat(64), { note: 'зарплата' });
    s.updateTxNotes('b'.repeat(64), { note: '   ' });
    expect(s.listTx({ uncommented: true }).map((t) => t.tx_hash[0])).toEqual(['b']);
  });
});

import { messageLink } from '../src/tg/client.js';
import { parseTgSource } from '../src/db.js';
describe('telegram source', () => {
  it('stores the message link with the transaction', () => {
    const s = new Store(':memory:');
    const h = 'f'.repeat(64);
    s.insertTx({ ...base, tx_hash: h, time: 1, direction: 'out', status: 'pending', suspicious: 0 });
    const link = messageLink('42', 7);
    expect(link).toBe('tg://openmessage?user_id=42&message_id=7');
    s.setTxSource(h, { peerId: '42', peerName: 'Иван', username: null, messageId: 7, date: 1, fromMe: false, snippet: 'кидай сюда', link });
    expect(parseTgSource(s.getTx(h)!.tg_source)?.link).toBe(link);
  });
});

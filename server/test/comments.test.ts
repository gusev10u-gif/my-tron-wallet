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

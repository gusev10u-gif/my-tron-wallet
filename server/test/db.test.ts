import { describe, expect, it } from 'vitest';
import { Store } from '../src/db.js';

const A = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const B = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';
const h = (n: number) => n.toString(16).padStart(64, '0');
const tx = (n: number, time: number, direction: 'in' | 'out', counterparty: string, status: 'pending' | 'confirmed' | 'failed' = 'confirmed') => ({
  tx_hash: h(n), time, direction, counterparty, amount_raw: '1000000', fee_sun: null, energy_used: null, status, block: null, suspicious: 0,
});

describe('Store', () => {
  it('очередь уведомлений: порядок, попытки, удаление', () => {
    const store = new Store(':memory:');
    const a = store.outboxAdd('первое', h(1), 1000);
    const b = store.outboxAdd('второе', null, 2000);
    expect(store.outboxPending().map((r) => r.text)).toEqual(['первое', 'второе']);
    expect(store.outboxPending()[0]).toMatchObject({ id: a, tx_hash: h(1), created_at: 1000, attempts: 0, last_error: null });
    store.outboxFailed(a, 'x'.repeat(900));
    expect(store.outboxPending()[0]).toMatchObject({ attempts: 1 });
    expect(store.outboxPending()[0]!.last_error).toHaveLength(500);
    expect(store.outboxStuck(500, 2000)).toBe(1);
    expect(store.outboxStuck(1500, 2000)).toBe(0);
    store.outboxDelete(a);
    expect(store.outboxPending().map((r) => r.id)).toEqual([b]);
  });

  it('transaction: при ошибке не остаётся половины изменений', () => {
    const store = new Store(':memory:');
    expect(() =>
      store.transaction(() => {
        store.insertTx(tx(1, 1000, 'in', A));
        store.outboxAdd('сообщение');
        throw new Error('сбой посередине');
      }),
    ).toThrow('сбой посередине');
    expect(store.getTx(h(1))).toBeNull();
    expect(store.outboxPending()).toHaveLength(0);
    expect(store.transaction(() => store.insertTx(tx(1, 1000, 'in', A)))).toBe(true);
    expect(store.getTx(h(1))).not.toBeNull();
  });

  it('знакомые адреса: отправленные (в том числе ещё не подтверждённые) и контакты, с моментом знакомства', () => {
    const store = new Store(':memory:');
    store.insertTx(tx(1, 5000, 'out', A, 'pending'));
    store.insertTx(tx(2, 3000, 'out', A));
    store.insertTx(tx(3, 4000, 'out', B, 'failed'));
    store.insertTx(tx(4, 100, 'in', B));
    expect(store.trustedAddresses()).toEqual([A]);
    expect(store.trustedSince()).toEqual([{ address: A, since: 3000 }]);
    expect(store.knownAddresses()).toEqual([{ address: A, name: null }]);
    store.upsertContact(B, 'Сергей');
    expect(store.trustedAddresses().sort()).toEqual([A, B].sort());
    expect(store.trustedSince().find((k) => k.address === B)!.since).toBeGreaterThan(1_700_000_000_000);
    expect(store.unflaggedIncoming().map((t) => t.tx_hash)).toEqual([h(4)]);
    store.setSuspicious(h(4), true);
    expect(store.unflaggedIncoming()).toHaveLength(0);
    expect(store.getTx(h(4))!.suspicious).toBe(1);
  });

  it('обновление старой базы добавляет очередь и не трогает данные', () => {
    const store = new Store(':memory:');
    store.insertTx(tx(1, 1000, 'in', A));
    // база со схемой предыдущей версии: без таблицы очереди
    store.db.exec('DROP TABLE outbox; DROP TABLE wallets; ALTER TABLE transactions DROP COLUMN wallet; ALTER TABLE transactions DROP COLUMN internal; UPDATE schema_version SET v = 3;');
    (store as unknown as { migrate: () => void }).migrate();
    expect(store.outboxPending()).toEqual([]);
    expect(store.getTx(h(1))).not.toBeNull();
  });

  it('обновление до v5: прежние операции привязываются к текущему адресу, он становится адресом №1', () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', A);
    store.insertTx(tx(1, 1000, 'in', B));
    store.db.exec('DROP TABLE wallets; ALTER TABLE transactions DROP COLUMN wallet; ALTER TABLE transactions DROP COLUMN internal; UPDATE schema_version SET v = 4;');
    (store as unknown as { migrate: () => void }).migrate();
    expect(store.getTx(h(1))!.wallet).toBe(A);
    expect(store.getTx(h(1))!.internal).toBe(0);
    expect(store.listWallets()).toEqual([{ address: A, idx: 0, created_at: 1000, archived_at: null, receive_until: null }]);
    expect(store.walletIndex).toBe(0);
  });

  it('плановая смена: новый адрес текущий, прежний на приёме, затем закрыт', () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', A);
    store.setActiveWallet(B, 1, 5000, 1000);
    expect(store.walletAddress).toBe(B);
    expect(store.walletIndex).toBe(1);
    expect(store.ownAddresses().sort()).toEqual([A, B].sort());
    // курсор нового адреса с момента смены: о первом же платеже бот сообщит
    expect(store.getSetting(`cursor:${B}`)).toBe('1000');
    const old = store.getWallet(A)!;
    expect(old.archived_at).toBe(1000);
    expect(store.walletStatus(old, 2000)).toBe('receiving');
    expect(store.walletStatus(old, 6000)).toBe('closed');
    expect(store.walletStatus(store.getWallet(B)!)).toBe('active');
  });

  it('поиск: имя контакта и кириллица без учёта регистра', () => {
    const store = new Store(':memory:');
    store.insertTx(tx(1, 1000, 'out', A));
    store.insertTx(tx(2, 2000, 'in', B));
    store.upsertContact(A, 'Ромашка');
    store.updateTxNotes(h(2), { note: 'Предоплата' });
    const find = (q: string) => store.listTx({ q }).map((t) => t.tx_hash);
    expect(find('ромаш')).toEqual([h(1)]);
    expect(find('ПРЕДОПЛАТА')).toEqual([h(2)]);
    expect(find('100%')).toEqual([]);
  });
});

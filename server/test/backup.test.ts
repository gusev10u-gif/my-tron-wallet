import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackupScheduler, decryptBackup, encryptBackup, lastDueAt, makeBackup } from '../src/backup.js';
import { Store } from '../src/db.js';

const PW = 'correct horse battery';

describe('backup', () => {
  it('round-trips and rejects a wrong password or a foreign file', () => {
    const plain = Buffer.from('hello '.repeat(1000));
    const enc = encryptBackup(plain, PW);
    expect(enc.includes(Buffer.from('hello hello'))).toBe(false);
    expect(decryptBackup(enc, PW).equals(plain)).toBe(true);
    expect(() => decryptBackup(enc, 'wrong password!')).toThrow(/Неверный пароль/);
    expect(() => decryptBackup(Buffer.from('not a backup at all, just some bytes that are long enough to pass'), PW)).toThrow(/не файл/);
  });

  it('snapshots a live database into a file that opens as the same data', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bk-test-'));
    const store = new Store(join(dir, 'w.db'));
    store.setSetting('wallet_address', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
    store.upsertContact('TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', 'Иван');
    const { file, filename } = makeBackup(store, PW, new Date('2026-12-10T23:00:00Z'));
    expect(filename).toBe('wallet-backup-2026-12-10.wbk');
    const restored = join(dir, 'restored.db');
    writeFileSync(restored, decryptBackup(file, PW));
    const copy = new Store(restored);
    expect(copy.walletAddress).toBe('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
    expect(copy.contactName('TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf')).toBe('Иван');
  });

  it('computes the last due time', () => {
    const at = (s: string) => Date.parse(s);
    expect(lastDueAt(at('2026-12-10T23:00:00Z'), 23)).toBe(at('2026-12-10T23:00:00Z'));
    expect(lastDueAt(at('2026-12-10T22:59:00Z'), 23)).toBe(at('2026-12-09T23:00:00Z'));
  });

  it('sends once per day and catches up after downtime', async () => {
    const store = new Store(':memory:');
    let now = Date.parse('2026-12-10T22:00:00Z');
    const send = vi.fn(async () => undefined);
    const s = new BackupScheduler({ store, password: PW, hourUtc: 23, send, now: () => now });
    expect(await s.tick()).toBe(true); // копий ещё не было: догоняем вчерашнюю
    expect(await s.tick()).toBe(false);
    now = Date.parse('2026-12-10T23:05:00Z');
    expect(await s.tick()).toBe(true);
    now = Date.parse('2026-12-11T10:00:00Z');
    expect(await s.tick()).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![1]).toBe('wallet-backup-2026-12-10.wbk');
  });

  it('keeps the schedule when sending fails', async () => {
    const store = new Store(':memory:');
    const send = vi.fn(async () => { throw new Error('telegram down'); });
    const log = vi.fn();
    const s = new BackupScheduler({ store, password: PW, hourUtc: 23, send, log, now: () => Date.parse('2026-12-10T23:05:00Z') });
    expect(await s.tick()).toBe(false);
    expect(log).toHaveBeenCalled();
    expect(store.getSetting('last_backup_at')).toBeNull();
  });
});

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Store } from './db.js';

/**
 * Резервная копия базы (история, контакты, метки, настройки): снимок SQLite → gzip → AES-256-GCM.
 * Ключ из пароля BACKUP_PASSWORD (scrypt). Ключей кошелька в базе нет, но есть адреса, суммы и
 * фрагменты переписки, поэтому в чат уходит только зашифрованный файл.
 * Формат: "WLTBK1" | соль 16 | iv 12 | тег 16 | шифртекст.
 */
const MAGIC = Buffer.from('WLTBK1');
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

const keyFrom = (password: string, salt: Buffer) => scryptSync(password, salt, 32, SCRYPT);

export function encryptBackup(plain: Buffer, password: string): Buffer {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyFrom(password, salt), iv);
  const body = Buffer.concat([c.update(gzipSync(plain)), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]);
}

export function decryptBackup(file: Buffer, password: string): Buffer {
  if (file.length < MAGIC.length + 44 || !file.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Это не файл резервной копии кошелька');
  let o = MAGIC.length;
  const salt = file.subarray(o, (o += 16));
  const iv = file.subarray(o, (o += 12));
  const tag = file.subarray(o, (o += 16));
  const d = createDecipheriv('aes-256-gcm', keyFrom(password, salt), iv);
  d.setAuthTag(tag);
  try {
    return gunzipSync(Buffer.concat([d.update(file.subarray(o)), d.final()]));
  } catch {
    throw new Error('Неверный пароль или файл повреждён');
  }
}

/** Целостный снимок базы (VACUUM INTO не мешает работе сервиса). */
export function snapshotDb(store: Store): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'wallet-backup-'));
  const path = join(dir, 'snapshot.db');
  try {
    store.db.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
    return readFileSync(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function makeBackup(store: Store, password: string, now = new Date()): { file: Buffer; filename: string } {
  return { file: encryptBackup(snapshotDb(store), password), filename: `wallet-backup-${now.toISOString().slice(0, 10)}.wbk` };
}

/** Время последнего запланированного запуска (ежедневно в hourUtc:00 UTC), не позже now. */
export function lastDueAt(now: number, hourUtc: number): number {
  const d = new Date(now);
  const due = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hourUtc);
  return due <= now ? due : due - 86_400_000;
}

export interface BackupSchedulerDeps {
  store: Store;
  password: string;
  hourUtc: number;
  send: (file: Buffer, filename: string, caption: string) => Promise<void>;
  log?: (msg: string, e?: unknown) => void;
  now?: () => number;
}

const LAST_KEY = 'last_backup_at';

/** Раз в сутки отправляет копию; пропущенный запуск (сервер был выключен) догоняется при старте. */
export class BackupScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  constructor(private readonly d: BackupSchedulerDeps) {}

  async run(reason = 'по расписанию'): Promise<void> {
    const now = (this.d.now ?? Date.now)();
    const { file, filename } = makeBackup(this.d.store, this.d.password, new Date(now));
    await this.d.send(file, filename, `Резервная копия базы кошелька (${reason}). Файл зашифрован вашим паролем BACKUP_PASSWORD. Ключей кошелька в нём нет.`);
    this.d.store.setSetting(LAST_KEY, String(now));
  }

  async tick(): Promise<boolean> {
    if (this.running) return false;
    const now = (this.d.now ?? Date.now)();
    const last = Number(this.d.store.getSetting(LAST_KEY) ?? 0);
    if (last >= lastDueAt(now, this.d.hourUtc)) return false;
    this.running = true;
    try {
      await this.run();
      return true;
    } catch (e) {
      this.d.log?.('backup failed', e);
      return false;
    } finally {
      this.running = false;
    }
  }

  start(intervalMs = 10 * 60_000) {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
  }
}

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Direction = 'in' | 'out';
export type TxStatus = 'pending' | 'confirmed' | 'failed';

export interface TxRow {
  tx_hash: string;
  time: number; // unix ms
  direction: Direction;
  counterparty: string;
  amount_raw: string; // USDT, 6 знаков после запятой, целое в строке
  fee_sun: number | null;
  energy_used: number | null;
  status: TxStatus;
  block: number | null;
  label: string | null;
  category: string | null;
  note: string | null;
  suspicious: number; // 0 | 1
  fail_reason: string | null;
  tg_source?: string | null;
  /** Свой адрес, к которому относится операция (после плановой смены их несколько) */
  wallet?: string | null;
  /** 1 — перенос между своими адресами: не доход и не расход */
  internal?: number;
}

/** Адрес кошелька: текущий или прежний после плановой смены. */
export interface WalletRow {
  address: string;
  /** Номер адреса в сид-фразе: m/44'/195'/0'/0/idx */
  idx: number;
  created_at: number;
  archived_at: number | null;
  /** До этого момента прежний адрес «на приёме» */
  receive_until: number | null;
}
export type WalletStatus = 'active' | 'receiving' | 'closed';

export interface Contact {
  address: string;
  name: string;
  /** Метка: «Поставщик», «Клиент»… */
  label: string | null;
  /** В белом списке: перевод без дополнительной проверки */
  trusted: boolean;
  created_at: number;
}

const MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS transactions (
     tx_hash      TEXT PRIMARY KEY,
     time         INTEGER NOT NULL,
     direction    TEXT NOT NULL CHECK (direction IN ('in','out')),
     counterparty TEXT NOT NULL,
     amount_raw   TEXT NOT NULL,
     fee_sun      INTEGER,
     energy_used  INTEGER,
     status       TEXT NOT NULL CHECK (status IN ('pending','confirmed','failed')),
     block        INTEGER,
     label        TEXT,
     category     TEXT,
     note         TEXT,
     suspicious   INTEGER NOT NULL DEFAULT 0,
     fail_reason  TEXT
   );
   CREATE INDEX IF NOT EXISTS tx_time ON transactions(time);
   CREATE INDEX IF NOT EXISTS tx_counterparty ON transactions(counterparty);
   CREATE TABLE IF NOT EXISTS contacts (
     address    TEXT PRIMARY KEY,
     name       TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE TABLE IF NOT EXISTS settings (
     key   TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );`,
  // v2: откуда взят адрес получателя (сообщение в Telegram), JSON
  `ALTER TABLE transactions ADD COLUMN tg_source TEXT;`,
  // v3: метки контактов и белый список
  `ALTER TABLE contacts ADD COLUMN label TEXT;
   ALTER TABLE contacts ADD COLUMN trusted INTEGER NOT NULL DEFAULT 0;`,
  // v4: очередь уведомлений бота: сообщение удаляется только после успешной отправки
  `CREATE TABLE IF NOT EXISTS outbox (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     text       TEXT NOT NULL,
     tx_hash    TEXT,
     created_at INTEGER NOT NULL,
     attempts   INTEGER NOT NULL DEFAULT 0,
     last_error TEXT
   );`,
  // v5: несколько своих адресов (плановая смена), к какому адресу относится операция, переносы между своими
  `CREATE TABLE IF NOT EXISTS wallets (
     address       TEXT PRIMARY KEY,
     idx           INTEGER NOT NULL,
     created_at    INTEGER NOT NULL,
     archived_at   INTEGER,
     receive_until INTEGER
   );
   ALTER TABLE transactions ADD COLUMN wallet TEXT;
   ALTER TABLE transactions ADD COLUMN internal INTEGER NOT NULL DEFAULT 0;
   UPDATE transactions SET wallet = (SELECT value FROM settings WHERE key = 'wallet_address');`,
];

/** Уведомление, которое ещё не доставлено в Telegram. */
export interface OutboxRow {
  id: number;
  text: string;
  tx_hash: string | null;
  created_at: number;
  attempts: number;
  last_error: string | null;
}

export class Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate() {
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL)');
    const row = this.db.prepare('SELECT v FROM schema_version').get() as { v: number } | undefined;
    let v = row?.v ?? 0;
    if (!row) this.db.prepare('INSERT INTO schema_version (v) VALUES (0)').run();
    while (v < MIGRATIONS.length) {
      this.db.exec(MIGRATIONS[v]!);
      v++;
      this.db.prepare('UPDATE schema_version SET v = ?').run(v);
    }
  }

  /** Несколько изменений одним действием: либо применятся все, либо ни одно. */
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ---- settings ----
  getSetting(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value ?? null;
  }
  setSetting(key: string, value: string) {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }
  deleteSetting(key: string) {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }
  get walletAddress(): string | null {
    return this.getSetting('wallet_address');
  }

  // ---- свои адреса ----
  /** Все свои адреса, новые первыми. Адрес, заданный до появления смены, записывается как №0. */
  listWallets(): WalletRow[] {
    const cur = this.walletAddress;
    if (cur && !this.db.prepare('SELECT 1 FROM wallets WHERE address = ?').get(cur)) {
      const first = this.db.prepare('SELECT MIN(time) AS t FROM transactions').get() as { t: number | null };
      // Адрес задан в обход смены (например, новая сид-фраза): прежние закрываем.
      this.db.prepare('UPDATE wallets SET archived_at = COALESCE(archived_at, ?), receive_until = NULL WHERE archived_at IS NULL').run(Date.now());
      this.db.prepare('INSERT INTO wallets (address, idx, created_at) VALUES (?, ?, ?)').run(cur, 0, Number(first.t ?? Date.now()));
    }
    return this.db.prepare('SELECT * FROM wallets ORDER BY created_at DESC, idx DESC').all() as unknown as WalletRow[];
  }
  getWallet(address: string): WalletRow | null {
    this.listWallets();
    return (this.db.prepare('SELECT * FROM wallets WHERE address = ?').get(address) as unknown as WalletRow) ?? null;
  }
  walletStatus(w: WalletRow, now = Date.now()): WalletStatus {
    if (w.address === this.walletAddress) return 'active';
    return w.receive_until != null && w.receive_until > now ? 'receiving' : 'closed';
  }
  /** Номер текущего адреса в сид-фразе. */
  get walletIndex(): number {
    const a = this.walletAddress;
    return a ? (this.getWallet(a)?.idx ?? 0) : 0;
  }
  /** Все свои адреса: текущий и прежние. */
  ownAddresses(): string[] {
    return this.listWallets().map((w) => w.address);
  }
  /**
   * Сделать адрес текущим. Прежний текущий остаётся «на приёме» до receiveUntil (null — сразу закрыт).
   * Курсор нового адреса ставится на «сейчас»: о платеже, пришедшем сразу после смены, бот сообщит.
   */
  setActiveWallet(address: string, idx: number, receiveUntil: number | null, now = Date.now()) {
    this.transaction(() => {
      this.listWallets();
      const cur = this.walletAddress;
      if (cur && cur !== address) {
        this.db.prepare('UPDATE wallets SET archived_at = ?, receive_until = ? WHERE address = ?').run(now, receiveUntil, cur);
      }
      this.db
        .prepare(`INSERT INTO wallets (address, idx, created_at) VALUES (?, ?, ?)
                  ON CONFLICT(address) DO UPDATE SET idx = excluded.idx, archived_at = NULL, receive_until = NULL`)
        .run(address, idx, now);
      if (this.getSetting(`cursor:${address}`) === null && cur) this.setSetting(`cursor:${address}`, String(now));
      this.setSetting('wallet_address', address);
    });
  }

  // ---- transactions ----
  getTx(hash: string): TxRow | null {
    return (this.db.prepare('SELECT * FROM transactions WHERE tx_hash = ?').get(hash) as unknown as TxRow) ?? null;
  }

  /** Вставляет новую запись. Возвращает true, если запись новая. */
  insertTx(tx: Omit<TxRow, 'label' | 'category' | 'note' | 'fail_reason'> & Partial<TxRow>): boolean {
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO transactions
         (tx_hash, time, direction, counterparty, amount_raw, fee_sun, energy_used, status, block, label, category, note, suspicious, fail_reason, wallet, internal)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        tx.tx_hash,
        tx.time,
        tx.direction,
        tx.counterparty,
        tx.amount_raw,
        tx.fee_sun ?? null,
        tx.energy_used ?? null,
        tx.status,
        tx.block ?? null,
        tx.label ?? null,
        tx.category ?? null,
        tx.note ?? null,
        tx.suspicious ?? 0,
        tx.fail_reason ?? null,
        tx.wallet ?? this.walletAddress,
        tx.internal ?? 0,
      );
    return Number(res.changes) > 0;
  }

  updateTxChain(hash: string, p: { status: TxStatus; block?: number | null; fee_sun?: number | null; energy_used?: number | null; time?: number; fail_reason?: string | null }) {
    this.db
      .prepare(
        `UPDATE transactions SET status = ?, block = COALESCE(?, block), fee_sun = COALESCE(?, fee_sun),
         energy_used = COALESCE(?, energy_used), time = COALESCE(?, time), fail_reason = ? WHERE tx_hash = ?`,
      )
      .run(p.status, p.block ?? null, p.fee_sun ?? null, p.energy_used ?? null, p.time ?? null, p.fail_reason ?? null, hash);
  }

  setTxSource(hash: string, source: TgSource) {
    this.db.prepare('UPDATE transactions SET tg_source = ? WHERE tx_hash = ?').run(JSON.stringify(source), hash);
  }

  updateTxNotes(hash: string, p: { label?: string | null; category?: string | null; note?: string | null }): boolean {
    const cur = this.getTx(hash);
    if (!cur) return false;
    this.db
      .prepare('UPDATE transactions SET label = ?, category = ?, note = ? WHERE tx_hash = ?')
      .run(
        p.label !== undefined ? p.label : cur.label,
        p.category !== undefined ? p.category : cur.category,
        p.note !== undefined ? p.note : cur.note,
        hash,
      );
    return true;
  }

  listTx(f: { direction?: Direction; from?: number; to?: number; q?: string; uncommented?: boolean; limit?: number; offset?: number } = {}): TxRow[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    // Без комментария: не считаем неудавшиеся и подозрительные (спам-переводы для подмены адреса).
    if (f.uncommented) where.push("(note IS NULL OR trim(note) = '') AND status != 'failed' AND suspicious = 0");
    if (f.direction) { where.push('direction = ?'); args.push(f.direction); }
    if (f.from !== undefined) { where.push('time >= ?'); args.push(f.from); }
    if (f.to !== undefined) { where.push('time < ?'); args.push(f.to); }
    if (f.q) {
      // LIKE в SQLite не различает регистр только у латиницы, поэтому кириллицу ищем в трёх написаниях.
      const low = f.q.toLowerCase();
      const forms = [...new Set([f.q, low, low.charAt(0).toUpperCase() + low.slice(1)])].map((x) => `%${x}%`);
      const cols = ['counterparty', 'label', 'category', 'note', 'tx_hash'];
      const any = [...cols.map((c) => `${c} LIKE ?`), 'counterparty IN (SELECT address FROM contacts WHERE name LIKE ?)'].join(' OR ');
      where.push(`(${forms.map(() => any).join(' OR ')})`);
      for (const x of forms) args.push(...Array<string>(cols.length + 1).fill(x));
    }
    const sql = `SELECT * FROM transactions ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                 ORDER BY time DESC LIMIT ? OFFSET ?`;
    args.push(f.limit ?? 50, f.offset ?? 0);
    return this.db.prepare(sql).all(...args) as unknown as TxRow[];
  }

  pendingOutgoing(): TxRow[] {
    return this.db.prepare(`SELECT * FROM transactions WHERE status = 'pending'`).all() as unknown as TxRow[];
  }

  /**
   * Все адреса, на которые мы отправляли, плюс контакты. Ещё не подтверждённые переводы тоже считаются:
   * подделка под получателя приходит через считаные секунды после отправки.
   */
  trustedAddresses(): string[] {
    const rows = this.db
      .prepare(
        `SELECT address AS a FROM contacts
         UNION SELECT counterparty AS a FROM transactions WHERE direction = 'out' AND status IN ('pending', 'confirmed')`,
      )
      .all() as { a: string }[];
    return rows.map((r) => r.a);
  }

  /**
   * Те же адреса с моментом, с которого они нам знакомы (первая отправка или добавление в контакты).
   * Для перепроверки старых входящих: сравниваем только с тем, что было известно на тот момент.
   */
  trustedSince(): Array<{ address: string; since: number }> {
    const rows = this.db
      .prepare(
        `SELECT a AS address, MIN(since) AS since FROM (
           SELECT address AS a, created_at AS since FROM contacts
           UNION ALL
           SELECT counterparty AS a, time AS since FROM transactions WHERE direction = 'out' AND status IN ('pending', 'confirmed')
         ) GROUP BY a`,
      )
      .all() as Array<{ address: string; since: number }>;
    return rows.map((r) => ({ address: r.address, since: Number(r.since) }));
  }

  /** Входящие, которые пока не помечены как подозрительные (для перепроверки по новым правилам). */
  unflaggedIncoming(): TxRow[] {
    return this.db.prepare(`SELECT * FROM transactions WHERE direction = 'in' AND suspicious = 0 ORDER BY time`).all() as unknown as TxRow[];
  }
  setSuspicious(hash: string, suspicious: boolean) {
    this.db.prepare('UPDATE transactions SET suspicious = ? WHERE tx_hash = ?').run(suspicious ? 1 : 0, hash);
  }

  // ---- очередь уведомлений ----
  outboxAdd(text: string, txHash: string | null = null, now = Date.now()): number {
    const r = this.db.prepare('INSERT INTO outbox (text, tx_hash, created_at) VALUES (?, ?, ?)').run(text, txHash, now);
    return Number(r.lastInsertRowid);
  }
  outboxPending(): OutboxRow[] {
    return this.db.prepare('SELECT * FROM outbox ORDER BY id').all() as unknown as OutboxRow[];
  }
  outboxDelete(id: number) {
    this.db.prepare('DELETE FROM outbox WHERE id = ?').run(id);
  }
  outboxFailed(id: number, error: string) {
    this.db.prepare('UPDATE outbox SET attempts = attempts + 1, last_error = ? WHERE id = ?').run(error.slice(0, 500), id);
  }
  /** Сколько уведомлений не удаётся доставить дольше olderThanMs. */
  outboxStuck(olderThanMs: number, now = Date.now()): number {
    const r = this.db.prepare('SELECT count(*) AS n FROM outbox WHERE created_at <= ? AND attempts > 0').get(now - olderThanMs) as { n: number };
    return Number(r.n);
  }

  hasSentTo(address: string): boolean {
    return !!this.db
      .prepare(`SELECT 1 FROM transactions WHERE direction = 'out' AND status = 'confirmed' AND counterparty = ? LIMIT 1`)
      .get(address);
  }

  // ---- contacts ----
  listContacts(): Contact[] {
    const rows = this.db.prepare('SELECT * FROM contacts ORDER BY name COLLATE NOCASE').all() as unknown as Array<Omit<Contact, 'trusted'> & { trusted: number }>;
    return rows.map((r) => ({ address: r.address, name: r.name, label: r.label ?? null, trusted: !!r.trusted, created_at: r.created_at }));
  }
  /** Создать или обновить контакт. Не переданные метка и отметка «доверенный» остаются прежними. */
  upsertContact(address: string, name: string, extra: { label?: string | null; trusted?: boolean } = {}) {
    const cur = this.db.prepare('SELECT label, trusted FROM contacts WHERE address = ?').get(address) as { label: string | null; trusted: number } | undefined;
    const label = extra.label !== undefined ? extra.label : (cur?.label ?? null);
    const trusted = extra.trusted !== undefined ? (extra.trusted ? 1 : 0) : (cur?.trusted ?? 0);
    this.db
      .prepare(
        `INSERT INTO contacts (address, name, label, trusted, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(address) DO UPDATE SET name = excluded.name, label = excluded.label, trusted = excluded.trusted`,
      )
      .run(address, name, label, trusted, Date.now());
  }
  isTrusted(address: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM contacts WHERE address = ? AND trusted = 1').get(address);
  }
  /** Известные адреса с именами: контакты и те, на которые уже отправляли (в том числе только что). Для поиска похожих. */
  knownAddresses(): Array<{ address: string; name: string | null }> {
    const rows = this.db
      .prepare(
        `SELECT c.address AS address, c.name AS name FROM contacts c
         UNION SELECT t.counterparty AS address, NULL AS name FROM transactions t
           WHERE t.direction = 'out' AND t.status IN ('pending', 'confirmed') AND t.counterparty NOT IN (SELECT address FROM contacts)`,
      )
      .all() as Array<{ address: string; name: string | null }>;
    return rows;
  }
  deleteContact(address: string) {
    this.db.prepare('DELETE FROM contacts WHERE address = ?').run(address);
  }
  contactName(address: string): string | null {
    const r = this.db.prepare('SELECT name FROM contacts WHERE address = ?').get(address) as { name: string } | undefined;
    return r?.name ?? null;
  }
}

/** Сообщение в Telegram, из которого взят адрес получателя. */
export interface TgSource {
  peerId: string;
  peerName: string;
  username: string | null;
  messageId: number;
  date: number;
  fromMe: boolean;
  snippet: string;
  /** Открывает именно это сообщение в приложении Telegram */
  link: string;
}

export function parseTgSource(v: string | null | undefined): TgSource | null {
  if (!v) return null;
  try { return JSON.parse(v) as TgSource; } catch { return null; }
}

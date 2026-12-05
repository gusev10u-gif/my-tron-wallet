import { readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { TelegramClient, Api } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { extractPaymentSuggestions, type ChatMessage, type PaymentSuggestion } from './extract.js';

/**
 * Подключение к аккаунту владельца (сессия «Wallet»).
 * Используются ровно три действия: список последних личных чатов,
 * чтение последних сообщений выбранного чата, отправка адреса кошелька в выбранный чат.
 */
export interface TgConfig {
  apiId: number;
  apiHash: string;
  sessionPath: string;
}

export interface RecentPeer {
  id: string;
  name: string;
  username: string | null;
}

export const DEVICE = { deviceModel: 'Wallet', systemVersion: 'server', appVersion: '1.0' };

export function makeClient(cfg: TgConfig, session = ''): TelegramClient {
  const client = new TelegramClient(new StringSession(session), cfg.apiId, cfg.apiHash, {
    ...DEVICE,
    connectionRetries: 5,
  });
  client.setLogLevel('error' as never);
  return client;
}

export function loadSession(path: string): string | null {
  return existsSync(path) ? readFileSync(path, 'utf8').trim() || null : null;
}

export function saveSession(path: string, s: string) {
  writeFileSync(path, s, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export class TgService {
  private client: TelegramClient | null = null;
  private connecting: Promise<TelegramClient> | null = null;
  /** id → сущность из последнего списка чатов (только они разрешены для чтения/отправки) */
  private peers = new Map<string, Api.User>();

  constructor(private readonly cfg: TgConfig, private readonly ignoreIds: string[] = []) {}

  get configured(): boolean {
    return !!loadSession(this.cfg.sessionPath);
  }

  private async getClient(): Promise<TelegramClient> {
    if (this.client?.connected) return this.client;
    this.connecting ??= (async () => {
      const s = loadSession(this.cfg.sessionPath);
      if (!s) throw new Error('Telegram не подключён: выполните вход (npm run tg-login)');
      const c = makeClient(this.cfg, s);
      await c.connect();
      if (!(await c.checkAuthorization())) throw new Error('Сессия Telegram завершена: войдите заново');
      this.client = c;
      return c;
    })().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  /** 5 последних личных чатов с людьми (без ботов, себя и сервисных). */
  async recent(limit = 5): Promise<RecentPeer[]> {
    const c = await this.getClient();
    const dialogs = await c.getDialogs({ limit: 40 });
    const out: RecentPeer[] = [];
    this.peers.clear();
    for (const d of dialogs) {
      const e = d.entity;
      if (!(e instanceof Api.User) || e.bot || e.self || e.deleted || e.support) continue;
      const id = e.id.toString();
      if (this.ignoreIds.includes(id) || id === '777000') continue;
      this.peers.set(id, e);
      out.push({ id, name: [e.firstName, e.lastName].filter(Boolean).join(' ') || e.username || id, username: e.username ?? null });
      if (out.length >= limit) break;
    }
    return out;
  }

  private peer(id: string): Api.User {
    const p = this.peers.get(id);
    if (!p) throw new Error('Этот чат не из списка последних, обновите список');
    return p;
  }

  async suggestions(id: string, exclude: string[]): Promise<PaymentSuggestion[]> {
    const c = await this.getClient();
    const msgs = await c.getMessages(this.peer(id), { limit: 30 });
    const list: ChatMessage[] = msgs
      .filter((m) => typeof m.message === 'string' && m.message.length > 0)
      .map((m) => ({ id: m.id, date: m.date * 1000, out: !!m.out, text: m.message }));
    return extractPaymentSuggestions(list, exclude);
  }

  async sendAddress(id: string, address: string, network: string): Promise<void> {
    const c = await this.getClient();
    const net = network === 'nile' ? ' (тестовая сеть Nile)' : '';
    await c.sendMessage(this.peer(id), { message: `Мой адрес USDT, сеть TRON (TRC20)${net}:\n${address}` });
  }

  async close() {
    await this.client?.disconnect().catch(() => undefined);
  }
}

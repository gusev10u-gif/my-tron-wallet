import { readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { TelegramClient, Api } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { extractPaymentSuggestions, type ChatMessage, type PaymentSuggestion } from './extract.js';
import type { TgSource } from '../db.js';

/** Ссылка на сообщение в личном чате: открывает его в приложении Telegram. */
export function messageLink(userId: string, messageId: number): string {
  return `tg://openmessage?user_id=${userId}&message_id=${messageId}`;
}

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

  /**
   * Проверяет, что в сообщении messageId чата id действительно есть адрес, и возвращает
   * данные для истории со ссылкой на это сообщение.
   */
  async messageSource(id: string, messageId: number, address: string): Promise<TgSource | null> {
    const c = await this.getClient();
    const peer = this.peer(id);
    const [m] = await c.getMessages(peer, { ids: [messageId] });
    if (!m || typeof m.message !== 'string' || !m.message.includes(address)) return null;
    const text = m.message.replace(/\s+/g, ' ').trim();
    return {
      peerId: id,
      peerName: [peer.firstName, peer.lastName].filter(Boolean).join(' ') || peer.username || id,
      username: peer.username ?? null,
      messageId,
      date: m.date * 1000,
      fromMe: !!m.out,
      snippet: text.length > 160 ? text.slice(0, 157) + '…' : text,
      link: messageLink(id, messageId),
    };
  }

  async suggestions(id: string, exclude: string[]): Promise<PaymentSuggestion[]> {
    const c = await this.getClient();
    const msgs = await c.getMessages(this.peer(id), { limit: 30 });
    const list: ChatMessage[] = msgs
      .filter((m) => typeof m.message === 'string' && m.message.length > 0)
      .map((m) => ({ id: m.id, date: m.date * 1000, out: !!m.out, text: m.message }));
    return extractPaymentSuggestions(list, exclude);
  }

  // Only the bare address, so the recipient can copy it with one tap.
  async sendAddress(id: string, address: string, _network: string): Promise<void> {
    const c = await this.getClient();
    await c.sendMessage(this.peer(id), { message: address });
  }

  /** Ищет личный чат по id: сначала среди последних, иначе в списке диалогов. */
  private async findUser(c: TelegramClient, id: string): Promise<Api.User> {
    const known = this.peers.get(id);
    if (known) return known;
    for (const d of await c.getDialogs({ limit: 200 })) {
      if (d.entity instanceof Api.User && d.entity.id.toString() === id) return d.entity;
    }
    throw new Error('Чат не найден в Telegram');
  }

  /**
   * Пересылает сообщение-источник в «Избранное»: оттуда Telegram даёт перейти
   * к нему в исходном чате (ссылки на сообщения личных чатов в Mini App не открываются).
   */
  async forwardToSaved(id: string, messageId: number): Promise<void> {
    const c = await this.getClient();
    const user = await this.findUser(c, id);
    await c.forwardMessages('me', { messages: [messageId], fromPeer: user });
  }

  /** Текст составляет сервер (шаблон), из Mini App произвольный текст не принимается. */
  async sendText(id: string, text: string): Promise<void> {
    const c = await this.getClient();
    await c.sendMessage(this.peer(id), { message: text });
  }

  async close() {
    await this.client?.disconnect().catch(() => undefined);
  }
}

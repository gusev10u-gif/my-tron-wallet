import { describe, expect, it, vi } from 'vitest';
import { createBot } from '../src/bot.js';
import { Store } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import type { TronClient } from '../src/tron.js';

const OWNER = 111;
const config = loadConfig({
  BOT_TOKEN: '123456:TEST_TOKEN_abcdefghijklmnop',
  OWNER_TELEGRAM_ID: String(OWNER),
  PUBLIC_URL: 'https://wallet.example.com',
  DB_PATH: ':memory:',
} as NodeJS.ProcessEnv);

function setup() {
  const store = new Store(':memory:');
  const tron = {
    getAccount: vi.fn(async () => ({ activated: true, trxSun: 20_000_000n, usdtRaw: 250_000_000n })),
    getEnergyPriceSun: vi.fn(async () => 100),
  } as unknown as TronClient;
  const onAddressChanged = vi.fn(async () => undefined);
  const { bot } = createBot({ config, store, tron, onAddressChanged });
  bot.botInfo = { id: 999, is_bot: true, first_name: 'W', username: 'w_bot', can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false } as never;
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    return { ok: true, result: { message_id: 1, date: 0, chat: { id: OWNER, type: 'private' } } } as never;
  });
  let uid = 1;
  const send = (fromId: number, text: string) =>
    bot.handleUpdate({
      update_id: uid++,
      message: {
        message_id: uid, date: 0, text,
        chat: { id: fromId, type: 'private', first_name: 'x' },
        from: { id: fromId, is_bot: false, first_name: 'x' },
        entities: text.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: text.split(' ')[0]!.length }] : undefined,
      },
    } as never);
  return { store, calls, send, onAddressChanged };
}

describe('bot', () => {
  it('ignores everyone except the owner', async () => {
    const { calls, send } = setup();
    await send(222, '/start');
    await send(222, '/balance');
    expect(calls).toHaveLength(0);
  });

  it('sets watch address and shows balance', async () => {
    const { store, calls, send, onAddressChanged } = setup();
    await send(OWNER, '/address not-an-address');
    expect(String(calls.at(-1)!.payload.text)).toContain('не похоже на адрес');
    await send(OWNER, '/address TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
    expect(store.walletAddress).toBe('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
    expect(onAddressChanged).toHaveBeenCalled();
    await send(OWNER, '/balance');
    const text = String(calls.at(-1)!.payload.text);
    expect(text).toContain('250.00 USDT');
    expect(text).toContain('20.00 TRX');
    expect(text).toMatch(/примерно на 2 перевод/);
  });

  it('deletes a pasted seed phrase', async () => {
    const { calls, send } = setup();
    await send(OWNER, 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
    expect(calls.map((c) => c.method)).toContain('deleteMessage');
  });
});

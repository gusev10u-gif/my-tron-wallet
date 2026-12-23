import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CALLBACK_DATA_MAX_BYTES, createBot, labelData, parseLabelData, txKeyboard } from '../src/bot.js';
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

type Call = { method: string; payload: Record<string, unknown> };
/** Ответ «Telegram» на вызов: undefined = успех, объект = отказ, throw = сбой сети. */
type Respond = (call: Call) => { error_code: number; description: string } | undefined;

function setup(respond?: Respond) {
  const store = new Store(':memory:');
  const tron = {
    getAccount: vi.fn(async () => ({ activated: true, trxSun: 20_000_000n, usdtRaw: 250_000_000n })),
    getEnergyPriceSun: vi.fn(async () => 100),
  } as unknown as TronClient;
  const onAddressChanged = vi.fn(async () => undefined);
  const { bot, notify } = createBot({ config, store, tron, onAddressChanged, lastSyncAt: () => Date.now() - 12_000 });
  bot.botInfo = { id: 999, is_bot: true, first_name: 'W', username: 'w_bot', can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false } as never;
  const calls: Call[] = [];
  bot.api.config.use(async (_prev, method, payload) => {
    const call = { method, payload: payload as Record<string, unknown> };
    calls.push(call);
    const refused = respond?.(call);
    if (refused) return { ok: false, ...refused } as never;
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
  /** Нажатие кнопки под сообщением бота */
  const press = (data: string) =>
    bot.handleUpdate({
      update_id: uid++,
      callback_query: {
        id: String(uid), chat_instance: 'x', data,
        from: { id: OWNER, is_bot: false, first_name: 'x' },
        message: { message_id: 5, date: 0, text: 'x', chat: { id: OWNER, type: 'private', first_name: 'x' } },
      },
    } as never);
  /** Ответ владельца на сообщение бота */
  const replyTo = (botText: string, text: string) =>
    bot.handleUpdate({
      update_id: uid++,
      message: {
        message_id: uid, date: 0, text,
        chat: { id: OWNER, type: 'private', first_name: 'x' },
        from: { id: OWNER, is_bot: false, first_name: 'x' },
        reply_to_message: { message_id: 7, date: 0, text: botText, chat: { id: OWNER, type: 'private', first_name: 'x' }, from: { id: 999, is_bot: true, first_name: 'W' } },
      },
    } as never);
  return { store, calls, send, press, replyTo, notify, onAddressChanged };
}

const HASH = 'f3a1b2c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f80';
const bytes = (s: string) => Buffer.byteLength(s, 'utf8');
type Kb = { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> };
const buttons = (c: Call) => ((c.payload.reply_markup as Kb | undefined)?.inline_keyboard ?? []).flat();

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

  it('/month присылает отчёт и сверяет остаток с сетью', async () => {
    const { store, calls, send } = setup();
    store.setSetting('wallet_address', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
    const row = { direction: 'in' as const, counterparty: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', fee_sun: null, energy_used: null, status: 'confirmed' as const, block: null, suspicious: 0 };
    store.insertTx({ ...row, tx_hash: 'a', time: Date.now() - 60 * 86_400_000, amount_raw: '200000000' });
    store.insertTx({ ...row, tx_hash: 'b', time: Date.now(), amount_raw: '50000000' });
    await send(OWNER, '/month');
    const text = String(calls.at(-1)!.payload.text);
    expect(calls.at(-1)!.payload.parse_mode).toBe('HTML');
    expect(text).toContain('Входящий остаток: <b>200</b>');
    expect(text).toMatch(/\+50<\/pre>/);
    expect(text).toContain('Конечный остаток: <b>250</b>');
    expect(text).not.toContain('⚠️');
  });

  it('deletes a pasted seed phrase', async () => {
    const { calls, send } = setup();
    await send(OWNER, 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
    expect(calls.map((c) => c.method)).toContain('deleteMessage');
  });
});

describe('уведомления владельцу', () => {
  it('данные кнопки укладываются в лимит Telegram (64 байта) и разбираются обратно в хеш', () => {
    const data = labelData(HASH)!;
    expect(bytes(data)).toBeLessThanOrEqual(CALLBACK_DATA_MAX_BYTES);
    expect(parseLabelData(data)).toBe(HASH);
    // прежний формат был длиннее лимита: именно из-за него Telegram отклонял все сообщения о платежах
    expect(bytes(`label:${HASH}`)).toBeGreaterThan(CALLBACK_DATA_MAX_BYTES);
    expect(labelData('not-a-hash')).toBeNull();
    expect(parseLabelData('l:short')).toBeNull();
    expect(parseLabelData(`label:${HASH}`)).toBeNull();
  });

  it('у всех кнопок бота данные не длиннее 64 байт', async () => {
    const { store, calls, send, notify } = setup();
    store.setSetting('wallet_address', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
    store.insertTx({ tx_hash: HASH, time: 1, direction: 'in', counterparty: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', amount_raw: '200000000', fee_sun: null, energy_used: null, status: 'confirmed', block: null, suspicious: 0 });
    await notify('⬇️ Получено 200.00 USDT', { txHash: HASH });
    await send(OWNER, '/address TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf'); // смена адреса: кнопка с адресом внутри
    await send(OWNER, '/export');
    await send(OWNER, '/start');
    await send(OWNER, '/test');
    const all = calls.flatMap(buttons);
    const withData = all.filter((b) => b.callback_data !== undefined);
    expect(withData.length).toBeGreaterThanOrEqual(10);
    for (const b of withData) expect(bytes(b.callback_data!), b.text).toBeLessThanOrEqual(CALLBACK_DATA_MAX_BYTES);
  });

  it('сообщение о платеже уходит с кнопками «Добавить метку» и Tronscan', async () => {
    const { calls, notify } = setup();
    await notify('⬇️ Получено 200.00 USDT', { txHash: HASH });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.payload.chat_id).toBe(OWNER);
    const [label, scan] = buttons(calls[0]!);
    expect(label!.text).toBe('Добавить метку');
    expect(parseLabelData(label!.callback_data!)).toBe(HASH);
    expect(scan!.url).toBe(config.explorerTx + HASH);
    expect(txKeyboard('not-a-hash', config.explorerTx).inline_keyboard.flat()).toHaveLength(1); // без хеша остаётся только ссылка
  });

  it('кнопка «Добавить метку» спрашивает метку и сохраняет ответ', async () => {
    const { store, calls, press, replyTo } = setup();
    store.insertTx({ tx_hash: HASH, time: 1, direction: 'in', counterparty: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', amount_raw: '200000000', fee_sun: null, energy_used: null, status: 'confirmed', block: null, suspicious: 0 });
    await press(labelData(HASH)!);
    const prompt = calls.find((c) => c.method === 'sendMessage')!;
    expect(String(prompt.payload.text)).toContain(HASH);
    await replyTo(String(prompt.payload.text), 'Биржа');
    expect(store.getTx(HASH)!.label).toBe('Биржа');
    expect(String(calls.at(-1)!.payload.text)).toContain('сохранена');
  });

  it('если Telegram отклоняет сообщение с кнопками, тот же текст уходит без кнопок, со ссылкой', async () => {
    const { calls, notify } = setup((c) => (c.payload.reply_markup ? { error_code: 400, description: 'Bad Request: BUTTON_DATA_INVALID' } : undefined));
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await notify('⬇️ Получено 200.00 USDT', { txHash: HASH });
    err.mockRestore();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.payload.reply_markup).toBeUndefined();
    expect(String(calls[1]!.payload.text)).toBe(`⬇️ Получено 200.00 USDT\n${config.explorerTx}${HASH}`);
  });

  it('сбой сети и прочие отказы не глотает: сообщение должно остаться в очереди', async () => {
    const blocked = setup(() => ({ error_code: 403, description: 'Forbidden: bot was blocked by the user' }));
    await expect(blocked.notify('⬇️ Получено 1.00 USDT', { txHash: HASH })).rejects.toThrow(/403/);
    expect(blocked.calls).toHaveLength(1);
    const offline = setup(() => { throw new Error('getaddrinfo EAI_AGAIN api.telegram.org'); });
    await expect(offline.notify('⬇️ Получено 1.00 USDT', { txHash: HASH })).rejects.toThrow(/EAI_AGAIN/);
    expect(offline.calls).toHaveLength(1); // без второй попытки «без кнопок»: дело не в сообщении
    await expect(offline.notify('⛽ мало TRX')).rejects.toThrow(/EAI_AGAIN/);
  });

  it('/test присылает проверочное сообщение с настоящими кнопками', async () => {
    const { store, calls, send } = setup();
    await send(OWNER, '/test');
    expect(String(calls.at(-1)!.payload.text)).toMatch(/бот на связи[\s\S]*опрошена 12 сек назад[\s\S]*без кнопок/);
    expect(buttons(calls.at(-1)!)).toHaveLength(0);
    store.insertTx({ tx_hash: HASH, time: 1, direction: 'in', counterparty: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', amount_raw: '200000000', fee_sun: null, energy_used: null, status: 'confirmed', block: null, suspicious: 0 });
    store.outboxAdd('ждёт отправки');
    await send(OWNER, '/test');
    expect(String(calls.at(-1)!.payload.text)).toContain('В очереди на отправку: 1');
    expect(parseLabelData(buttons(calls.at(-1)!)[0]!.callback_data!)).toBe(HASH);
  });

  it('сбой ответа на команду не роняет обработку (иначе Telegram повторял бы сообщение)', async () => {
    const { send } = setup(() => { throw new Error('offline'); });
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(send(OWNER, '/start')).resolves.toBeUndefined();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});

// ---- сквозная проверка через настоящий HTTP: «Telegram» с тем же правилом, что и настоящий ----
// Настоящий Bot API отклоняет сообщение целиком, если данные хоть одной кнопки длиннее 64 байт
// (400 BUTTON_DATA_INVALID). Именно так терялись все уведомления о платежах.

describe('уведомление доходит до Telegram', () => {
  let server: Server;
  let apiRoot = '';
  const received: Array<{ path: string; body: Record<string, unknown> }> = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as Record<string, unknown>;
        received.push({ path: req.url ?? '', body });
        const kb = (body.reply_markup as Kb | undefined)?.inline_keyboard ?? [];
        const bad = kb.flat().some((b) => b.callback_data !== undefined && (bytes(b.callback_data) < 1 || bytes(b.callback_data) > 64));
        res.setHeader('content-type', 'application/json');
        if (bad) {
          res.statusCode = 400;
          res.end(JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: BUTTON_DATA_INVALID' }));
          return;
        }
        res.end(JSON.stringify({ ok: true, result: { message_id: received.length, date: 0, chat: { id: OWNER, type: 'private' }, text: body.text } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    apiRoot = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
  });

  const make = () => createBot({ config, store: new Store(':memory:'), tron: {} as TronClient, apiRoot });

  it('сообщение о входящем платеже принимается вместе с кнопками', async () => {
    received.length = 0;
    await make().notify('⬇️ Получено 171500.00 USDT\nОт: TL47U4…kdhLo1\nБаланс: 177435.462997 USDT', { txHash: HASH });
    expect(received).toHaveLength(1); // с первой попытки, без запасного варианта
    expect(received[0]!.path).toBe(`/bot${config.BOT_TOKEN}/sendMessage`);
    expect(received[0]!.body.chat_id).toBe(OWNER);
    expect(buttons({ method: 'sendMessage', payload: received[0]!.body }).map((b) => b.text)).toEqual(['Добавить метку', 'Tronscan']);
  });

  it('прежние данные кнопки этот же «Telegram» отклоняет, а запасной вариант всё равно доставляет текст', async () => {
    received.length = 0;
    const { bot, notify } = make();
    // воспроизводим старую ошибку: кнопка с данными в 70 байт
    await expect(
      bot.api.sendMessage(OWNER, 'x', { reply_markup: { inline_keyboard: [[{ text: 'Добавить метку', callback_data: `label:${HASH}` }]] } }),
    ).rejects.toThrow(/400: Bad Request: BUTTON_DATA_INVALID/);
    // а если кнопки когда-нибудь снова сломаются, владелец получит текст без них
    received.length = 0;
    bot.api.config.use(async (prev, method, payload, signal) => {
      const p = payload as { reply_markup?: Kb };
      if (p.reply_markup) p.reply_markup.inline_keyboard[0]![0]!.callback_data = 'x'.repeat(65);
      return prev(method, payload, signal);
    });
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await notify('⬇️ Получено 200.00 USDT', { txHash: HASH });
    err.mockRestore();
    expect(received).toHaveLength(2);
    expect(received[1]!.body.reply_markup).toBeUndefined();
    expect(String(received[1]!.body.text)).toContain(`Получено 200.00 USDT\n${config.explorerTx}${HASH}`);
  });
});

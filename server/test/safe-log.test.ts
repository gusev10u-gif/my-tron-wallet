import { afterEach, describe, expect, it, vi } from 'vitest';
import { GrammyError, HttpError } from 'grammy';
import { describeError, errSerializer, logError, redact, setLogSecrets } from '../src/safe-log.js';

const TOKEN = '7712345678:AAHk3v9XrZp0Qw_e-RtYuIoPaSdFgHjKlZx';
const url = `https://api.telegram.org/bot${TOKEN}/sendMessage`;

afterEach(() => setLogSecrets([]));

describe('журнал без секретов', () => {
  it('убирает токен бота из адреса запроса и сам по себе, даже без списка секретов', () => {
    expect(redact(`request to ${url} failed, reason: getaddrinfo EAI_AGAIN`)).toBe(
      'request to https://api.telegram.org/bot<скрыто>/sendMessage failed, reason: getaddrinfo EAI_AGAIN',
    );
    expect(redact(`token: '${TOKEN}'`)).toBe("token: '<скрыто>'");
    // обычные числа, время и хеши не трогает
    const plain = '2026-12-11T14:04:46Z Получено 171500.00 USDT 0f3a' + 'b'.repeat(60);
    expect(redact(plain)).toBe(plain);
  });

  it('убирает заданные секреты где бы они ни встретились', () => {
    setLogSecrets(['catfee-secret-value', 'short', undefined, 'backup password 123']);
    expect(redact('sign=catfee-secret-value; p=backup password 123; short')).toBe('sign=<скрыто>; p=<скрыто>; short');
  });

  it('ошибка сети grammY печатается без токена (так он попал в журнал на сервере)', () => {
    const fetchError = Object.assign(new Error(`request to ${url} failed, reason: socket hang up`), { type: 'system', code: 'ECONNRESET' });
    const e = new HttpError("Network request for 'sendMessage' failed!", fetchError);
    const text = describeError(e);
    expect(text).toContain("Network request for 'sendMessage' failed!");
    expect(text).toContain('socket hang up');
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain('AAHk3v9');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    logError('watcher: «отправка уведомлений» не выполнено', e);
    expect(String(spy.mock.calls[0]![0])).not.toContain('AAHk3v9');
    spy.mockRestore();
  });

  it('из ошибки обработчика берёт только сам сбой, а не контекст запроса с токеном', () => {
    const inner = new GrammyError("Call to 'sendMessage' failed!", { ok: false, error_code: 400, description: 'Bad Request: BUTTON_DATA_INVALID' }, 'sendMessage', { chat_id: 1, text: 'x' });
    const botError = Object.assign(new Error('BotError'), { error: inner, ctx: { api: { token: TOKEN }, update: { update_id: 5 } } });
    const text = describeError(botError);
    expect(text).toContain('BUTTON_DATA_INVALID');
    expect(text).not.toContain('AAHk3v9');
    const s = errSerializer(botError);
    expect(s.type).toBe('GrammyError');
    expect(JSON.stringify(s)).not.toContain('AAHk3v9');
    // и если контекст всё же напечатан целиком
    expect(describeError({ api: { token: TOKEN } })).not.toContain('AAHk3v9');
  });
});

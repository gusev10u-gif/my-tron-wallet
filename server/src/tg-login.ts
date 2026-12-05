/**
 * Одноразовый вход в Telegram сессией «Wallet».
 * Телефон, код и пароль двухэтапной проверки вводит владелец в терминале; они никуда не сохраняются,
 * сохраняется только файл сессии (права 600).
 *   docker compose run --rm -it wallet node dist/tg-login.js
 */
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { existsSync } from 'node:fs';
import { makeClient, saveSession } from './tg/client.js';

for (const p of ['.env', '../.env']) if (existsSync(p)) { process.loadEnvFile(p); break; }

const apiId = Number(process.env.TG_API_ID);
const apiHash = process.env.TG_API_HASH ?? '';
const sessionPath = process.env.TG_SESSION_PATH ?? './data/tg.session';
if (!apiId || !apiHash) {
  console.error('Нужны TG_API_ID и TG_API_HASH в .env');
  process.exit(1);
}

const rl = createInterface({ input: stdin, output: stdout });
const ask = (q: string) => rl.question(q);

const client = makeClient({ apiId, apiHash, sessionPath });
await client.start({
  phoneNumber: () => ask('Номер телефона (+7…): '),
  phoneCode: () => ask('Код из Telegram: '),
  password: () => ask('Пароль двухэтапной проверки (если есть): '),
  onError: (e) => console.error('Ошибка:', e.message),
});
saveSession(sessionPath, String(client.session.save()));
const me = await client.getMe();
console.log(`Готово: вошли как ${(me as { firstName?: string }).firstName ?? 'вы'}. Сессия «Wallet» сохранена в ${sessionPath}.`);
console.log('Завершить её можно в Telegram → Настройки → Устройства.');
await client.disconnect();
rl.close();
process.exit(0);

import { existsSync } from 'node:fs';
import { InputFile, webhookCallback } from 'grammy';
import { loadConfig, dbPathFor } from './config.js';
import { Store } from './db.js';
import { TronClient } from './tron.js';
import { createBot, BOT_COMMANDS } from './bot.js';
import { Watcher, rescanSuspicious } from './watcher.js';
import { buildApi } from './api.js';
import type { Notifier } from './notify.js';
import { TgService } from './tg/client.js';
import { CatFeeRenter } from './catfee.js';
import { BackupScheduler } from './backup.js';
import { logError, redact, setLogSecrets } from './safe-log.js';

function loadDotEnv() {
  for (const p of ['.env', '../.env']) {
    if (existsSync(p)) {
      process.loadEnvFile(p);
      return;
    }
  }
}

async function main() {
  loadDotEnv();
  const config = loadConfig();
  // Ни один из секретов не должен попасть в журнал, даже внутри текста чужой ошибки.
  setLogSecrets([
    config.BOT_TOKEN, config.WEBHOOK_SECRET, config.TRONGRID_API_KEY, config.TG_API_HASH,
    config.CATFEE_API_KEY, config.CATFEE_API_SECRET, config.BACKUP_PASSWORD,
  ]);
  // Отдельная база на каждую сеть, чтобы история Nile не смешивалась с основной сетью.
  const store = new Store(dbPathFor(config.DB_PATH, config.network));
  const tron = new TronClient(config.tronApiUrl, config.TRONGRID_API_KEY);

  let notify: Notifier = async () => undefined;
  const watcher = new Watcher({
    store,
    tron,
    usdtContract: config.usdtContract,
    trxLowThresholdSun: BigInt(Math.round(config.TRX_LOW_THRESHOLD * 1e6)),
    notify: (t, o) => notify(t, o),
    log: logError,
  });
  const onAddressChanged = async () => { await watcher.tick(); };

  // Резервная копия: тихо (без звука) зашифрованным файлом в чат с ботом.
  let backup: BackupScheduler | undefined;
  const { bot, notify: botNotify } = createBot({
    config, store, tron, onAddressChanged,
    runBackup: () => (backup ? backup.run('по команде /backup') : Promise.reject(new Error('no backup'))),
    lastSyncAt: () => watcher.lastSyncAt,
    apiRoot: config.TELEGRAM_API_URL?.replace(/\/$/, ''),
  });
  notify = botNotify;
  if (config.BACKUP_PASSWORD) {
    backup = new BackupScheduler({
      store,
      password: config.BACKUP_PASSWORD,
      hourUtc: config.BACKUP_HOUR_UTC,
      send: async (file, filename, caption) => {
        await bot.api.sendDocument(config.OWNER_TELEGRAM_ID, new InputFile(file, filename), { caption, disable_notification: true });
      },
      log: logError,
    });
  }

  // Аренда энергии: только основная сеть (или явно заданный адрес API, например тестовая среда CatFee).
  const energy =
    config.CATFEE_API_KEY && config.CATFEE_API_SECRET && (config.network === 'mainnet' || config.CATFEE_API_URL)
      ? new CatFeeRenter({ apiKey: config.CATFEE_API_KEY, apiSecret: config.CATFEE_API_SECRET, baseUrl: config.CATFEE_API_URL })
      : undefined;

  const tg =
    config.TG_API_ID && config.TG_API_HASH
      ? new TgService(
          { apiId: config.TG_API_ID, apiHash: config.TG_API_HASH, sessionPath: config.TG_SESSION_PATH },
          [config.BOT_TOKEN.split(':')[0]!],
        )
      : undefined;

  const webhookPath = '/telegram/webhook';
  const app = await buildApi({
    config,
    store,
    tron,
    onAddressChanged,
    tg,
    energy,
    sendDocument: async (file, filename, caption) => {
      await bot.api.sendDocument(config.OWNER_TELEGRAM_ID, new InputFile(file, filename), { caption });
    },
    webhook:
      config.BOT_MODE === 'webhook'
        ? { path: webhookPath, handler: webhookCallback(bot, 'fastify', { secretToken: config.WEBHOOK_SECRET }) as never }
        : undefined,
  });

  await bot.api.setMyCommands(BOT_COMMANDS);
  if (config.publicUrl.startsWith('https://')) {
    await bot.api.setChatMenuButton({
      chat_id: config.OWNER_TELEGRAM_ID,
      menu_button: { type: 'web_app', text: 'Кошелёк', web_app: { url: `${config.publicUrl}/` } },
    }).catch((e) => logError('menu button:', e instanceof Error ? e.message : e));
  }

  await app.listen({ port: config.PORT, host: config.HOST });

  if (config.BOT_MODE === 'webhook') {
    await bot.api.setWebhook(`${config.publicUrl}${webhookPath}`, { secret_token: config.WEBHOOK_SECRET, drop_pending_updates: true });
  } else {
    await bot.api.deleteWebhook();
    void bot.start({ onStart: (me) => console.log(`bot @${me.username} started (polling)`) });
  }

  // Правила распознавания подделок могли стать строже: перепроверяем старые входящие и сообщаем один раз.
  try {
    const summary = rescanSuspicious(store);
    if (summary) store.outboxAdd(summary);
  } catch (e) {
    logError('перепроверка истории на подмену адреса не выполнена', e);
  }

  watcher.start(config.POLL_INTERVAL_SEC);
  backup?.start();
  console.log(`network=${config.network} address=${store.walletAddress ?? '(не задан)'} energy=${energy ? 'catfee' : 'off'} backup=${backup ? 'on' : 'off'}`);

  const shutdown = async () => {
    watcher.stop();
    backup?.stop();
    await tg?.close();
    await bot.stop().catch(() => undefined);
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(redact(e instanceof Error ? e.message : String(e)));
  process.exit(1);
});

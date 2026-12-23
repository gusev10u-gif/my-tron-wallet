import { Bot, GrammyError, InlineKeyboard, InputFile, type Context } from 'grammy';
import QRCode from 'qrcode';
import type { Config } from './config.js';
import type { Store, TxRow } from './db.js';
import type { TronClient } from './tron.js';
import { isTronAddress } from './tron.js';
import { getBalanceView } from './balance.js';
import { formatTrx, formatUsdt, shortAddr } from './money.js';
import { periodRange, toCsv, toXlsx } from './export.js';
import { monthReport, monthReportText } from './report.js';
import type { Notifier } from './notify.js';
import { logError } from './safe-log.js';

export interface BotDeps {
  config: Config;
  store: Store;
  tron: TronClient;
  /** Синхронизация сразу после смены адреса */
  onAddressChanged?: (address: string) => Promise<void>;
  /** Сделать и прислать резервную копию базы прямо сейчас */
  runBackup?: () => Promise<void>;
  /** Когда сервер в последний раз успешно опросил сеть TRON (unix мс) */
  lastSyncAt?: () => number | null;
  /** Другой адрес Bot API (свой сервер Bot API или проверка в тестах); по умолчанию api.telegram.org */
  apiRoot?: string;
}

/** Telegram принимает в данных кнопки не больше 64 байт. */
export const CALLBACK_DATA_MAX_BYTES = 64;

/**
 * Данные кнопки «Добавить метку». Хеш транзакции в hex сам занимает 64 символа, вместе с любым
 * префиксом это больше лимита Telegram, и он отклоняет всё сообщение (BUTTON_DATA_INVALID).
 * Поэтому хеш кладём в base64url: 43 символа, с префиксом 45 байт.
 */
export function labelData(txHash: string): string | null {
  if (!/^[0-9a-fA-F]{64}$/.test(txHash)) return null;
  return 'l:' + Buffer.from(txHash, 'hex').toString('base64url');
}

export function parseLabelData(data: string): string | null {
  const m = /^l:([A-Za-z0-9_-]{43})$/.exec(data);
  if (!m) return null;
  const hex = Buffer.from(m[1]!, 'base64url').toString('hex');
  return hex.length === 64 ? hex : null;
}

/** Кнопки под уведомлением об операции. */
export function txKeyboard(txHash: string, explorerTx: string): InlineKeyboard {
  const kb = new InlineKeyboard();
  const data = labelData(txHash);
  if (data) kb.text('Добавить метку', data);
  return kb.url('Tronscan', explorerTx + txHash);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const LABEL_PROMPT = 'Метка для операции';

/** «12 сек», «5 мин», «3 ч» */
export function agoText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} сек`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} мин`;
  return `${Math.round(m / 60)} ч`;
}

export function isOwner(ctx: Pick<Context, 'from'>, ownerId: number): boolean {
  return ctx.from?.id === ownerId;
}

export function formatTxLine(t: TxRow, contactName: string | null): string {
  const sign = t.direction === 'in' ? '⬇️ +' : '⬆️ −';
  const who = contactName ?? shortAddr(t.counterparty);
  const date = new Date(t.time).toISOString().slice(0, 16).replace('T', ' ');
  const status = t.status === 'pending' ? ' ⏳' : t.status === 'failed' ? ' ❌' : '';
  const warn = t.suspicious ? ' ⚠️ подозрительный' : '';
  const label = t.label ? ` · ${esc(t.label)}` : '';
  return `${sign}${formatUsdt(t.amount_raw)} USDT · ${esc(who)}${label}${status}${warn}\n<i>${date} UTC</i>`;
}

export function createBot(d: BotDeps) {
  const { config, store, tron } = d;
  // Запрос к Telegram ждём не дольше минуты (по умолчанию у grammY 500 секунд): зависшее соединение
  // иначе надолго остановило бы слежение за сетью, которое отправляет уведомления.
  const bot = new Bot(config.BOT_TOKEN, { client: { timeoutSeconds: 60, ...(d.apiRoot ? { apiRoot: d.apiRoot } : {}) } });
  const appUrl = `${config.publicUrl}/`;
  const canWebApp = appUrl.startsWith('https://');

  // Доступ только у владельца: всем остальным — молчание.
  // Сбой одного ответа не должен ронять обработку: в режиме webhook Telegram иначе повторяет то же сообщение.
  bot.use(async (ctx, next) => {
    if (!isOwner(ctx, config.OWNER_TELEGRAM_ID)) return;
    try {
      await next();
    } catch (e) {
      logError('bot: ошибка при обработке сообщения', e);
    }
  });

  /**
   * Уведомление владельцу. Если Telegram отклонил само сообщение (400, например из-за кнопок),
   * отправляем тот же текст без кнопок, со ссылкой: доставить текст важнее. Сбой сети и прочие
   * ошибки пробрасываем, сообщение останется в очереди и уйдёт при следующей попытке.
   */
  const notify: Notifier = async (text, opts) => {
    const hash = opts?.txHash;
    if (!hash) {
      await bot.api.sendMessage(config.OWNER_TELEGRAM_ID, text);
      return;
    }
    try {
      await bot.api.sendMessage(config.OWNER_TELEGRAM_ID, text, { reply_markup: txKeyboard(hash, config.explorerTx) });
    } catch (e) {
      if (!(e instanceof GrammyError) || e.error_code !== 400) throw e;
      logError(`notify: Telegram отклонил сообщение с кнопками (${e.description}), отправляю без кнопок`);
      await bot.api.sendMessage(config.OWNER_TELEGRAM_ID, `${text}\n${config.explorerTx}${hash}`, {
        link_preview_options: { is_disabled: true },
      });
    }
  };

  const openKb = (path = '') =>
    canWebApp ? new InlineKeyboard().webApp('Открыть кошелёк', appUrl + (path ? `#/${path}` : '')) : undefined;

  const needAddress = async (ctx: Context): Promise<string | null> => {
    const a = store.walletAddress;
    if (!a) {
      await ctx.reply(
        'Адрес кошелька ещё не задан.\nСоздайте кошелёк в Mini App или укажите публичный адрес для наблюдения:\n/address T…',
        { reply_markup: openKb() },
      );
      return null;
    }
    return a;
  };

  bot.command('start', async (ctx) => {
    const a = store.walletAddress;
    const net = config.network === 'nile' ? '\n\n🧪 Тестовая сеть Nile — монеты ненастоящие.' : '';
    await ctx.reply(
      `Личный USDT-кошелёк (TRON).\n` +
        (a ? `Адрес: <code>${a}</code>` : 'Адрес ещё не задан: /address T… или создайте кошелёк в Mini App.') +
        `\n\n/balance — баланс\n/receive — адрес и QR\n/send — отправить (в Mini App)\n/history — последние операции\n/month — отчёт за 30 дней: остатки и изменения по дням\n/export — выгрузка CSV/xlsx\n/contacts — контакты\n/test — проверить уведомления\n\nБот не хранит и никогда не спрашивает сид-фразу или PIN.` +
        net,
      { parse_mode: 'HTML', reply_markup: openKb() },
    );
  });

  bot.command('address', async (ctx) => {
    const arg = ctx.match.trim();
    const cur = store.walletAddress;
    if (!arg) {
      await ctx.reply(cur ? `Текущий адрес: <code>${cur}</code>` : 'Адрес не задан. Пример: /address TXk8…', { parse_mode: 'HTML' });
      return;
    }
    if (/\s/.test(arg) || arg.split(/\s+/).length > 1 || !isTronAddress(arg)) {
      await ctx.reply('Это не похоже на адрес TRON. Нужен публичный адрес, начинающийся с T (34 символа).\nНикогда не присылайте сюда сид-фразу или приватный ключ.');
      return;
    }
    if (cur && cur !== arg) {
      await ctx.reply(`Сменить адрес наблюдения?\nБыл: <code>${cur}</code>\nСтанет: <code>${arg}</code>\nИстория старого адреса останется в базе.`, {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard().text('Да, сменить', `setaddr:${arg}`).text('Отмена', 'cancel'),
      });
      return;
    }
    await setAddress(ctx, arg);
  });

  async function setAddress(ctx: Context, address: string) {
    store.setSetting('wallet_address', address);
    await ctx.reply(`Адрес сохранён: <code>${address}</code>\nЗагружаю историю из сети…`, { parse_mode: 'HTML' });
    try {
      await d.onAddressChanged?.(address);
      const n = store.listTx({ limit: 100000 }).length;
      await ctx.reply(`Готово. Операций в базе: ${n}. Новые входящие буду присылать сюда.`);
    } catch (e) {
      await ctx.reply(`Не удалось загрузить историю: ${(e as Error).message}. Попробую позже автоматически.`);
    }
  }

  bot.callbackQuery(/^setaddr:(T\w{33})$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const a = ctx.match[1]!;
    if (!isTronAddress(a)) return;
    await ctx.editMessageReplyMarkup();
    await setAddress(ctx, a);
  });
  bot.callbackQuery('cancel', async (ctx) => {
    await ctx.answerCallbackQuery('Отменено');
    await ctx.editMessageReplyMarkup();
  });

  bot.command('balance', async (ctx) => {
    const a = await needAddress(ctx);
    if (!a) return;
    const b = await getBalanceView(tron, a, config.usdtContract);
    const low = BigInt(b.trxSun) < BigInt(Math.round(config.TRX_LOW_THRESHOLD * 1e6));
    await ctx.reply(
      `💵 <b>${formatUsdt(b.usdtRaw)} USDT</b>\n⛽ ${formatTrx(b.trxSun)} TRX на комиссии — хватит примерно на ${b.transfersLeft} перевод(ов) (≈${formatTrx(b.typicalFeeSun)} TRX каждый)` +
        (low ? '\n\n⚠️ TRX мало, пополните, чтобы отправлять USDT.' : '') +
        (b.activated ? '' : '\n\nАдрес ещё не активирован в сети: он активируется первым входящим переводом.'),
      { parse_mode: 'HTML' },
    );
  });

  bot.command('receive', async (ctx) => {
    const a = await needAddress(ctx);
    if (!a) return;
    const png = await QRCode.toBuffer(a, { width: 512, margin: 2 });
    await ctx.replyWithPhoto(new InputFile(png, 'address.png'), {
      caption: `Адрес для USDT (TRC20):\n<code>${a}</code>\n\nПринимайте только USDT в сети TRON (TRC20).${config.network === 'nile' ? '\n🧪 Тестовая сеть Nile.' : ''}`,
      parse_mode: 'HTML',
    });
  });

  bot.command('send', async (ctx) => {
    if (!canWebApp) {
      await ctx.reply('Отправка работает только в Mini App, а для неё нужен HTTPS-адрес (PUBLIC_URL).');
      return;
    }
    await ctx.reply('Отправка подписывается только в Mini App, на вашем телефоне.', { reply_markup: openKb('send') });
  });

  bot.command('history', async (ctx) => {
    const a = await needAddress(ctx);
    if (!a) return;
    const txs = store.listTx({ limit: 10 });
    if (!txs.length) {
      await ctx.reply('Операций пока нет.');
      return;
    }
    await ctx.reply(txs.map((t) => formatTxLine(t, store.contactName(t.counterparty))).join('\n\n'), {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
  });

  // Остаток на начало, изменения по дням, остаток на конец. Считаем по истории и сверяем с сетью.
  bot.command('month', async (ctx) => {
    const a = await needAddress(ctx);
    if (!a) return;
    const own = store.ownAddresses();
    const onChain = await Promise.all(own.map((w) => tron.getAccount(w, config.usdtContract)))
      .then((accs) => accs.reduce((sum, acc) => sum + acc.usdtRaw, 0n))
      .catch((e) => {
        logError('month: остаток в сети не получен', e);
        return null;
      });
    // Историю читаем после ответа сети: платёж, пришедший за это время, уже будет в базе.
    const report = monthReport(store.listTx({ limit: 1_000_000 }), own, config.REPORT_UTC_OFFSET_HOURS);
    await ctx.reply(monthReportText(report, onChain, own.length), { parse_mode: 'HTML' });
  });

  bot.command('export', async (ctx) => {
    await ctx.reply('Выгрузка за период:', {
      reply_markup: new InlineKeyboard()
        .text('Месяц CSV', 'exp:month:csv').text('Год CSV', 'exp:year:csv').text('Всё CSV', 'exp:all:csv').row()
        .text('Месяц xlsx', 'exp:month:xlsx').text('Год xlsx', 'exp:year:xlsx').text('Всё xlsx', 'exp:all:xlsx'),
    });
  });

  bot.callbackQuery(/^exp:(month|year|all):(csv|xlsx)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const period = ctx.match[1] as 'month' | 'year' | 'all';
    const fmt = ctx.match[2] as 'csv' | 'xlsx';
    const r = periodRange(period);
    const txs = store.listTx({ from: r.from, to: r.to, limit: 1_000_000 });
    const name = (a: string) => store.contactName(a);
    const file =
      fmt === 'csv'
        ? Buffer.from(toCsv(txs, config.explorerTx, name), 'utf8')
        : await toXlsx(txs, config.explorerTx, name);
    await ctx.replyWithDocument(new InputFile(file, `usdt-${r.label}.${fmt}`), { caption: `Операций: ${txs.length} (${r.label})` });
  });

  bot.command('backup', async (ctx) => {
    if (!config.BACKUP_PASSWORD || !d.runBackup) {
      await ctx.reply('Резервные копии выключены: задайте BACKUP_PASSWORD в .env на сервере и перезапустите сервис.');
      return;
    }
    try {
      await d.runBackup();
    } catch {
      await ctx.reply('Не получилось сделать копию. Посмотрите журнал сервиса.');
    }
  });

  // Проверка уведомлений: то же сообщение с теми же кнопками, что приходит о платеже.
  bot.command('test', async (ctx) => {
    const last = store.listTx({ limit: 1 })[0];
    const syncAt = d.lastSyncAt?.() ?? null;
    const sync =
      syncAt === null
        ? 'Сеть TRON после запуска ещё не опрошена.'
        : `Сеть TRON опрошена ${agoText(Date.now() - syncAt)} назад.`;
    const queued = store.outboxPending().length;
    const text =
      `🔔 Проверка уведомлений: бот на связи.\n${sync}\n` +
      (queued ? `В очереди на отправку: ${queued}.\n` : '') +
      (last
        ? 'Кнопки ниже такие же, как под сообщением о платеже, и относятся к вашей последней операции.'
        : 'Операций пока нет, поэтому это сообщение без кнопок.');
    try {
      await notify(text, last ? { txHash: last.tx_hash } : undefined);
    } catch (e) {
      logError('test: уведомление не отправлено', e);
      await ctx.reply('Не получилось отправить проверочное уведомление. Причина записана в журнале сервера.');
    }
  });

  bot.command('contacts', async (ctx) => {
    const list = store.listContacts();
    const body = list.length
      ? list.map((c) => `• ${esc(c.name)} — <code>${c.address}</code>`).join('\n')
      : 'Контактов пока нет.';
    await ctx.reply(`${body}\n\nДобавить: /contact T… Имя\nУдалить: /contact T… -`, { parse_mode: 'HTML' });
  });

  bot.command('contact', async (ctx) => {
    const [addr, ...rest] = ctx.match.trim().split(/\s+/);
    const name = rest.join(' ').trim();
    if (!addr || !isTronAddress(addr) || !name) {
      await ctx.reply('Формат: /contact T… Имя  (или «-» вместо имени, чтобы удалить)');
      return;
    }
    if (name === '-') {
      store.deleteContact(addr);
      await ctx.reply('Контакт удалён.');
      return;
    }
    store.upsertContact(addr, name.slice(0, 64));
    await ctx.reply(`Сохранено: ${name} — ${shortAddr(addr)}\nПроверьте адрес целиком: ${addr}`);
  });

  // «Добавить метку» под уведомлением → ответ с текстом метки
  bot.callbackQuery(/^l:[A-Za-z0-9_-]{43}$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const hash = parseLabelData(ctx.callbackQuery.data);
    if (!hash) return;
    await ctx.reply(`${LABEL_PROMPT} ${hash}:\nНапишите метку ответом на это сообщение (например «Биржа»).`, {
      reply_markup: { force_reply: true, input_field_placeholder: 'Метка' },
    });
  });

  bot.on('message:text', async (ctx) => {
    const replied = ctx.message.reply_to_message?.text ?? '';
    const m = replied.match(new RegExp(`^${LABEL_PROMPT} ([0-9a-f]{64})`));
    if (m && ctx.message.reply_to_message?.from?.id === ctx.me.id) {
      const label = ctx.message.text.trim().slice(0, 64);
      const ok = store.updateTxNotes(m[1]!, { label });
      await ctx.reply(ok ? `Метка «${label}» сохранена.` : 'Операция не найдена.');
      return;
    }
    // Похоже на сид-фразу? Предупредить.
    const words = ctx.message.text.trim().split(/\s+/);
    if (words.length >= 12 && words.every((w) => /^[a-z]+$/.test(w))) {
      await ctx.deleteMessage().catch(() => undefined);
      await ctx.reply('⚠️ Похоже на сид-фразу. Я удалил сообщение из чата. Никогда не отправляйте её сюда. Если фраза настоящая, считайте её скомпрометированной и переведите средства на новый кошелёк.');
      return;
    }
    await ctx.reply('Не понял команду. Список: /start');
  });

  bot.catch((err) => logError('bot error', err.error));

  return { bot, notify };
}

export const BOT_COMMANDS = [
  { command: 'balance', description: 'Баланс USDT и TRX' },
  { command: 'receive', description: 'Адрес и QR-код' },
  { command: 'send', description: 'Отправить USDT (Mini App)' },
  { command: 'history', description: 'Последние операции' },
  { command: 'month', description: 'Отчёт за 30 дней: остатки и изменения' },
  { command: 'export', description: 'Выгрузка CSV / xlsx' },
  { command: 'contacts', description: 'Контакты' },
  { command: 'backup', description: 'Резервная копия базы' },
  { command: 'test', description: 'Проверить уведомления' },
  { command: 'address', description: 'Адрес кошелька' },
];

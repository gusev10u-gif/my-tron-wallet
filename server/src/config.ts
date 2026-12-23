import { z } from 'zod';

const NETWORKS = {
  nile: {
    apiUrl: 'https://nile.trongrid.io',
    usdtContract: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf',
    explorer: 'https://nile.tronscan.org/#/transaction/',
  },
  mainnet: {
    apiUrl: 'https://api.trongrid.io',
    usdtContract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
    explorer: 'https://tronscan.org/#/transaction/',
  },
} as const;

export type NetworkName = keyof typeof NETWORKS;

const schema = z.object({
  BOT_TOKEN: z.string().min(20, 'BOT_TOKEN: токен бота из BotFather'),
  OWNER_TELEGRAM_ID: z.coerce.number().int().positive(),
  // Другой адрес Bot API: свой сервер Bot API или стенд для проверки. Обычно не нужен.
  TELEGRAM_API_URL: z.string().url().optional(),
  TRON_NETWORK: z.enum(['nile', 'mainnet']).default('nile'),
  TRONGRID_API_KEY: z.string().optional(),
  TRON_API_URL: z.string().url().optional(),
  PUBLIC_URL: z.string().url(),
  PORT: z.coerce.number().int().default(3000),
  HOST: z.string().default('0.0.0.0'),
  DB_PATH: z.string().default('./data/wallet.db'),
  POLL_INTERVAL_SEC: z.coerce.number().int().min(5).default(15),
  BOT_MODE: z.enum(['polling', 'webhook']).default('polling'),
  WEBHOOK_SECRET: z.string().optional(),
  TRX_LOW_THRESHOLD: z.coerce.number().default(15),
  INIT_DATA_MAX_AGE_SEC: z.coerce.number().int().default(86400),
  MINIAPP_DIST: z.string().default('../miniapp/dist'),
  TG_API_ID: z.coerce.number().int().positive().optional(),
  TG_API_HASH: z.string().optional(),
  TG_SESSION_PATH: z.string().default('./data/tg.session'),
  // Аренда энергии через CatFee (необязательно): ключ и секрет из кабинета catfee.io
  CATFEE_API_KEY: z.string().optional(),
  CATFEE_API_SECRET: z.string().optional(),
  CATFEE_API_URL: z.string().url().optional(),
  // Ночная зашифрованная копия базы в чат с ботом (необязательно): пароль от 12 символов
  BACKUP_PASSWORD: z.string().min(12, 'BACKUP_PASSWORD: не короче 12 символов').optional(),
  BACKUP_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(23),
  // Границы дней в отчёте /month: сдвиг местного времени от UTC, по умолчанию Дубай (UTC+4)
  REPORT_UTC_OFFSET_HOURS: z.coerce.number().min(-12).max(14).default(4),
});

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = schema.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== '')));
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Ошибка конфигурации (.env):\n${msg}`);
  }
  const c = parsed.data;
  if (c.BOT_MODE === 'webhook' && !c.WEBHOOK_SECRET) {
    throw new Error('BOT_MODE=webhook требует WEBHOOK_SECRET');
  }
  const net = NETWORKS[c.TRON_NETWORK];
  return {
    ...c,
    network: c.TRON_NETWORK,
    tronApiUrl: c.TRON_API_URL ?? net.apiUrl,
    usdtContract: net.usdtContract,
    explorerTx: net.explorer,
    publicUrl: c.PUBLIC_URL.replace(/\/$/, ''),
  };
}

export function dbPathFor(path: string, network: string): string {
  if (network !== 'mainnet' || path === ':memory:') return path;
  return path.endsWith('.db') ? path.slice(0, -3) + '-mainnet.db' : path + '-mainnet';
}

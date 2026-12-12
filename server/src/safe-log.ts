import { inspect } from 'node:util';

/**
 * Журнал без секретов. Ошибка сети у grammY хранит внутри адрес запроса вместе с токеном бота
 * (https://api.telegram.org/bot<токен>/sendMessage), а ошибка обработчика (BotError) несёт весь
 * контекст запроса, где токен лежит в ctx.api. Поэтому объекты ошибок нельзя печатать как есть.
 */
let secrets: string[] = [];

export function setLogSecrets(list: Array<string | undefined | null>) {
  secrets = [...new Set(list.filter((s): s is string => typeof s === 'string' && s.length >= 8))]
    // длинные раньше: если один секрет входит в другой, сначала вырезаем больший
    .sort((a, b) => b.length - a.length);
}

export function redact(text: string): string {
  let out = text;
  for (const s of secrets) out = out.split(s).join('<скрыто>');
  // Токен бота узнаём и без списка секретов: «<id бота>:<35 символов>», в адресе запроса с приставкой bot
  return out.replace(/(bot)?\d{6,}:[A-Za-z0-9_-]{30,}/g, (_m, bot: string | undefined) => `${bot ?? ''}<скрыто>`);
}

function unwrap(e: unknown): unknown {
  // BotError: нужен только исходный сбой, а не контекст запроса
  if (typeof e === 'object' && e !== null && 'ctx' in e && 'error' in e) return (e as { error: unknown }).error;
  return e;
}

export function describeError(e: unknown): string {
  const inner = unwrap(e);
  return redact(typeof inner === 'string' ? inner : inspect(inner, { depth: 3, breakLength: 160 }));
}

export function logError(msg: string, e?: unknown) {
  console.error(e === undefined ? redact(msg) : `${redact(msg)} ${describeError(e)}`);
}

/** Для журнала Fastify (pino): только безопасные строки вместо объекта ошибки со всеми вложенными полями. */
export function errSerializer(e: unknown): { type: string; message: string; stack: string } {
  const inner = unwrap(e);
  return {
    type: inner instanceof Error ? inner.name : typeof inner,
    message: redact(inner instanceof Error ? inner.message : String(inner)),
    stack: describeError(inner),
  };
}

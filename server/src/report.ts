import type { TxRow } from './db.js';
import { USDT_DECIMALS, formatUnits } from './money.js';

const DAY_MS = 86_400_000;
export const REPORT_DAYS = 30;

export interface DayChange {
  /** «23.12» */
  day: string;
  /** Изменение остатка за день: плюс или минус */
  delta: bigint;
}

export interface MonthReport {
  /** Начало первого дня периода (unix мс) */
  from: number;
  opening: bigint;
  days: DayChange[];
  closing: bigint;
}

/**
 * На сколько операция изменила остаток USDT. Подозрительные входящие тоже считаются: это настоящие
 * деньги на счёте, иначе остаток разошёлся бы с сетью. Перенос между своими адресами остаток не меняет.
 */
function deltaOf(t: TxRow, own: Set<string>): bigint {
  if (t.status !== 'confirmed' || t.internal || own.has(t.counterparty)) return 0n;
  const amount = BigInt(t.amount_raw);
  return t.direction === 'in' ? amount : -amount;
}

/**
 * Остаток на начало, изменения по дням и остаток на конец за последние 30 дней, включая сегодня.
 * txs — вся история: остаток на начало складывается из операций до периода.
 * Границы дней — по местному времени владельца (utcOffsetHours).
 */
export function monthReport(txs: TxRow[], ownAddresses: string[], utcOffsetHours: number, now = Date.now()): MonthReport {
  const own = new Set(ownAddresses);
  const offset = utcOffsetHours * 3600_000;
  const firstDay = Math.floor((now + offset) / DAY_MS) - (REPORT_DAYS - 1);
  const deltas = Array<bigint>(REPORT_DAYS).fill(0n);
  let opening = 0n;
  for (const t of txs) {
    const i = Math.floor((t.time + offset) / DAY_MS) - firstDay;
    if (i < 0) opening += deltaOf(t, own);
    else deltas[Math.min(i, REPORT_DAYS - 1)]! += deltaOf(t, own);
  }
  return {
    from: firstDay * DAY_MS - offset,
    opening,
    days: deltas.map((delta, i) => ({ day: dayText(firstDay + i), delta })),
    closing: deltas.reduce((a, b) => a + b, opening),
  };
}

function dayText(day: number): string {
  const [, m, d] = new Date(day * DAY_MS).toISOString().slice(0, 10).split('-');
  return `${d}.${m}`;
}

/** 1234567.5 → «1 234 567.5»; у целых сумм копейки не пишем. */
export function groupUsdt(raw: bigint): string {
  const [int, frac] = formatUnits(raw < 0n ? -raw : raw, USDT_DECIMALS, 0).split('.');
  return `${raw < 0n ? '−' : ''}${int!.replace(/\B(?=(\d{3})+$)/g, ' ')}${frac ? '.' + frac : ''}`;
}

const signed = (v: bigint) => (v > 0n ? '+' : '') + groupUsdt(v);

/**
 * Текст для Telegram (HTML). onChain — остаток, который сейчас показывает сеть (null — сеть не ответила):
 * если он не сходится с историей, говорим об этом прямо.
 */
export function monthReportText(r: MonthReport, onChain: bigint | null, wallets: number): string {
  const sums = r.days.map((d) => signed(d.delta));
  const width = Math.max(...sums.map((s) => s.length));
  const table = r.days.map((d, i) => `${d.day}  ${sums[i]!.padStart(width)}`).join('\n');
  let note = '';
  if (onChain === null) {
    note = '\n\n⚠️ Сеть не ответила, остаток посчитан по истории операций и не сверен.';
  } else if (onChain !== r.closing) {
    note =
      `\n\n⚠️ В сети сейчас ${groupUsdt(onChain)} USDT, расхождение ${signed(onChain - r.closing)}. ` +
      'Обычно это перевод, который ещё подтверждается: повторите команду через пару минут.';
  }
  return (
    `📊 <b>Отчёт за ${REPORT_DAYS} дней, USDT</b>\n${r.days[0]!.day} – ${r.days.at(-1)!.day}` +
    (wallets > 1 ? `, все ваши адреса (${wallets})` : '') +
    `\n\nВходящий остаток: <b>${groupUsdt(r.opening)}</b>\n\n<pre>${table}</pre>\n\n` +
    `Конечный остаток: <b>${groupUsdt(r.closing)}</b>${note}`
  );
}

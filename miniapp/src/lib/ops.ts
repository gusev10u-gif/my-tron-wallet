import type { Tx } from './api';
import { TEST_AMOUNT_RAW } from './sendplan';

/** Операция в списке: один перевод или тест вместе с остатком. */
export interface Op {
  /** Хэш итогового перевода */
  key: string;
  main: Tx;
  test: Tx | null;
  /** Сумма вместе с тестом */
  amountRaw: bigint;
}

/** Остаток, отправленный позже суток после 11 USDT, считаем отдельным переводом. */
const PAIR_MS = 24 * 3600_000;
const isOut = (t: Tx) => t.direction === 'out' && !t.internal && t.status !== 'failed';

/**
 * Склеить тест 11 USDT с остатком: ближайший следующий перевод на тот же адрес в течение суток.
 * Принимает и возвращает список от новых к старым.
 */
export function groupOps(txs: Tx[]): Op[] {
  const testOf = new Map<string, Tx>();
  const used = new Set<string>();
  const asc = [...txs].reverse();
  asc.forEach((t, i) => {
    if (!isOut(t) || BigInt(t.amountRaw) !== TEST_AMOUNT_RAW || testOf.has(t.hash)) return;
    const next = asc.slice(i + 1).find((x) => isOut(x) && x.counterparty === t.counterparty);
    if (!next || next.time - t.time > PAIR_MS || BigInt(next.amountRaw) <= TEST_AMOUNT_RAW) return;
    testOf.set(next.hash, t);
    used.add(t.hash);
  });
  return txs.filter((t) => !used.has(t.hash)).map((main) => {
    const test = testOf.get(main.hash) ?? null;
    return { key: main.hash, main, test, amountRaw: BigInt(main.amountRaw) + BigInt(test?.amountRaw ?? '0') };
  });
}

export const opHashes = (o: Op) => (o.test ? [o.main.hash, o.test.hash] : [o.main.hash]);

/** Нужен ли операции комментарий: те же правила, что у сервера в uncommented=1. */
export function needsNote(o: Op): boolean {
  return [o.main, o.test].some((t) => !!t && !t.note?.trim() && t.status !== 'failed' && !t.suspicious && !t.internal);
}

/** Начало дня по времени телефона */
export const dayStart = (t: number) => new Date(t).setHours(0, 0, 0, 0);

export function dayTitle(t: number, now = Date.now()): string {
  const d = dayStart(t);
  if (d === dayStart(now)) return 'Сегодня';
  if (d === dayStart(dayStart(now) - 3600_000)) return 'Вчера';
  const sameYear = new Date(t).getFullYear() === new Date(now).getFullYear();
  return new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) }).replace(/ г\.$/, '');
}

export function byDay(ops: Op[]): Array<{ day: number; ops: Op[] }> {
  const out: Array<{ day: number; ops: Op[] }> = [];
  for (const o of ops) {
    const day = dayStart(o.main.time);
    const last = out[out.length - 1];
    if (last?.day === day) last.ops.push(o);
    else out.push({ day, ops: [o] });
  }
  return out;
}

export interface Period { id: string; title: string; from?: number; to?: number }

/** Периоды для выбора: последние 12 месяцев, год и всё время. */
export function periods(now = new Date()): Period[] {
  const y = now.getFullYear();
  const months = Array.from({ length: 12 }, (_, i) => {
    const a = new Date(y, now.getMonth() - i, 1);
    const b = new Date(y, now.getMonth() - i + 1, 1);
    const name = a.toLocaleDateString('ru-RU', { month: 'long' });
    return {
      id: `${a.getFullYear()}-${a.getMonth() + 1}`,
      title: name[0]!.toUpperCase() + name.slice(1) + (a.getFullYear() === y ? '' : ` ${a.getFullYear()}`),
      from: a.getTime(), to: b.getTime(),
    };
  });
  return [...months, { id: 'year', title: `Весь ${y} год`, from: new Date(y, 0, 1).getTime() }, { id: 'all', title: 'Всё время' }];
}

export function totals(txs: Tx[]): { inRaw: bigint; outRaw: bigint } {
  let inRaw = 0n, outRaw = 0n;
  for (const t of txs) {
    if (t.status === 'failed' || t.suspicious || t.internal) continue;
    if (t.direction === 'in') inRaw += BigInt(t.amountRaw);
    else outRaw += BigInt(t.amountRaw);
  }
  return { inRaw, outRaw };
}

/** Категории для быстрого выбора: сначала те, что владелец уже использует, затем стандартные. */
export const DEFAULT_CATEGORIES = ['Закупка', 'Услуги', 'Долг', 'Личное'];
export function categories(txs: Tx[], max = 6): string[] {
  const n = new Map<string, number>();
  for (const t of txs) if (t.category) n.set(t.category, (n.get(t.category) ?? 0) + 1);
  const own = [...n].sort((a, b) => b[1] - a[1]).map(([c]) => c);
  return [...new Set([...own, ...DEFAULT_CATEGORIES])].slice(0, max);
}

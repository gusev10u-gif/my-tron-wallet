/**
 * Подмена адреса (address poisoning): сразу после вашего перевода злоумышленник присылает мелочь
 * (или 0 USDT) с адреса, у которого начало и конец совпадают с адресом, которым вы пользуетесь,
 * в расчёте, что вы скопируете его из истории.
 *
 * На практике подделки совпадают по-разному: в боевом журнале встретился адрес с первыми 4 и
 * последними 6 символами настоящего. Поэтому считаем, сколько символов совпало с каждого конца,
 * а не требуем фиксированные «4 и 4».
 */
export type Similarity = 'strong' | 'weak' | null;

/** Сколько символов совпадает в начале (после общей для всех адресов «T») и в конце. */
export function commonEnds(a: string, b: string): { head: number; tail: number } {
  const max = Math.min(a.length, b.length) - 1;
  let head = 0;
  while (head < max && a[1 + head] === b[1 + head]) head++;
  let tail = 0;
  while (tail < max - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { head, tail };
}

/**
 * strong: случайно так не совпадает (вероятность порядка одной миллиардной на пару адресов).
 * weak: совпадение короче; для входящих считается подделкой только вместе с мелкой суммой.
 */
export function similarity(a: string, b: string): Similarity {
  if (a === b) return null;
  const { head, tail } = commonEnds(a, b);
  if (tail >= 5 || head >= 5 || (head >= 2 && tail >= 3 && head + tail >= 6)) return 'strong';
  if (tail >= 4 || head >= 4 || (head >= 2 && tail >= 3) || (head >= 3 && tail >= 2)) return 'weak';
  return null;
}

/** Адрес похож на другой (начало и конец совпадают, середина другая). Для предупреждений при отправке. */
export function looksLikeAddress(a: string, b: string): boolean {
  return similarity(a, b) !== null;
}

/** Мелкая сумма: приманки бывают в центах и единицах USDT. */
export const DUST_MAX_RAW = 20_000_000n;

/** Знакомый адрес, под который подделан отправитель, или null. */
export function lookalikeOf(from: string, amountRaw: bigint, known: string[]): string | null {
  if (known.includes(from)) return null;
  let weak: string | null = null;
  for (const k of known) {
    const s = similarity(from, k);
    if (s === 'strong') return k;
    if (s === 'weak' && weak === null) weak = k;
  }
  return weak !== null && amountRaw <= DUST_MAX_RAW ? weak : null;
}

export function isSuspiciousIncoming(from: string, amountRaw: bigint, trusted: string[], self?: string): boolean {
  if (amountRaw === 0n) return true;
  return lookalikeOf(from, amountRaw, self ? [...trusted, self] : trusted) !== null;
}

/**
 * Пара похожих адресов в короткой записи, в которой видно различие: показываем на два символа дальше
 * общего начала и общего конца. В обычной записи «6…6» хорошая подделка выглядит так же, как настоящий адрес.
 */
export function showPair(fake: string, real: string): [string, string] {
  const { head, tail } = commonEnds(fake, real);
  const first = Math.max(6, 1 + head + 2);
  const last = Math.max(6, tail + 2);
  if (first + last >= Math.min(fake.length, real.length)) return [fake, real];
  const cut = (a: string) => `${a.slice(0, first)}…${a.slice(-last)}`;
  return [cut(fake), cut(real)];
}

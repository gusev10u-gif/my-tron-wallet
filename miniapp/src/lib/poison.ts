/**
 * Подмена адреса (address poisoning): адрес, у которого совпадают начало и конец с известным,
 * но середина другая. Те же правила, что на сервере (server/src/poisoning.ts): считаем,
 * сколько символов совпало с каждого конца, потому что подделки совпадают по-разному
 * (в боевом журнале встретились первые 4 и последние 6 символов).
 */
export function commonEnds(a: string, b: string): { head: number; tail: number } {
  const max = Math.min(a.length, b.length) - 1;
  let head = 0;
  while (head < max && a[1 + head] === b[1 + head]) head++;
  let tail = 0;
  while (tail < max - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { head, tail };
}

export function looksLikeAddress(a: string, b: string): boolean {
  if (a === b) return false;
  const { head, tail } = commonEnds(a, b);
  return tail >= 4 || head >= 4 || (head >= 2 && tail >= 3) || (head >= 3 && tail >= 2);
}

export function findSimilar<T extends { address: string }>(addr: string, known: T[]): T | null {
  if (known.some((k) => k.address === addr)) return null;
  return known.find((k) => looksLikeAddress(addr, k.address)) ?? null;
}

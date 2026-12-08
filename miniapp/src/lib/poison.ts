/**
 * Подмена адреса (address poisoning): адрес, у которого совпадают первые и последние символы
 * с известным, но середина другая. Та же проверка, что на сервере (server/src/poisoning.ts).
 */
export function looksLikeAddress(a: string, b: string, head = 4, tail = 4): boolean {
  if (a === b) return false;
  return a.slice(1, 1 + head) === b.slice(1, 1 + head) && a.slice(-tail) === b.slice(-tail);
}

export function findSimilar<T extends { address: string }>(addr: string, known: T[]): T | null {
  if (known.some((k) => k.address === addr)) return null;
  return known.find((k) => looksLikeAddress(addr, k.address)) ?? null;
}

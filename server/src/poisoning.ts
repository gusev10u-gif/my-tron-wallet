/**
 * Отравление адреса (address poisoning): злоумышленник присылает копейки или 0 USDT
 * с адреса, у которого совпадают первые и последние символы с адресом, которым вы пользуетесь,
 * в расчёте, что вы скопируете его из истории.
 */
export function looksLikeAddress(a: string, b: string, head = 4, tail = 4): boolean {
  if (a === b) return false;
  // все адреса TRON начинаются с T, поэтому сравниваем символы после неё
  return a.slice(1, 1 + head) === b.slice(1, 1 + head) && a.slice(-tail) === b.slice(-tail);
}

export function isSuspiciousIncoming(from: string, amountRaw: bigint, trusted: string[], self?: string): boolean {
  if (amountRaw === 0n) return true;
  const candidates = self ? [...trusted, self] : trusted;
  if (candidates.includes(from)) return false;
  return candidates.some((t) => looksLikeAddress(from, t));
}

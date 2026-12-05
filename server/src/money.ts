export const USDT_DECIMALS = 6;
export const SUN_PER_TRX = 1_000_000;

/** "12.5" -> 12500000n. Бросает ошибку на неверном формате или лишних знаках. */
export function parseUnits(s: string, decimals = USDT_DECIMALS): bigint {
  const t = s.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error(`Неверная сумма: ${s}`);
  const [int, frac = ''] = t.split('.');
  if (frac.length > decimals) throw new Error(`Не больше ${decimals} знаков после запятой`);
  return BigInt(int!) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
}

/** 12500000n -> "12.5"; minFrac — минимум знаков после точки. */
export function formatUnits(raw: bigint | string | number, decimals = USDT_DECIMALS, minFrac = 2): string {
  const v = BigInt(raw);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const int = abs / base;
  let frac = (abs % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  if (frac.length < minFrac) frac = frac.padEnd(minFrac, '0');
  return `${neg ? '-' : ''}${int}${frac ? '.' + frac : ''}`;
}

export const formatUsdt = (raw: bigint | string | number) => formatUnits(raw, USDT_DECIMALS, 2);
export const formatTrx = (sun: bigint | string | number) => formatUnits(sun, 6, 2);

export function shortAddr(a: string, n = 6): string {
  return a.length <= n * 2 + 1 ? a : `${a.slice(0, n)}…${a.slice(-n)}`;
}

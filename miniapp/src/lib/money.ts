export function parseUsdt(s: string): bigint {
  const t = s.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,6})?$/.test(t)) throw new Error('Неверная сумма');
  const [i, f = ''] = t.split('.');
  return BigInt(i!) * 1_000_000n + BigInt(f.padEnd(6, '0') || '0');
}

export function fmt(raw: bigint | string | number, minFrac = 2): string {
  const v = BigInt(raw);
  const int = v / 1_000_000n;
  let frac = (v % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  if (frac.length < minFrac) frac = frac.padEnd(minFrac, '0');
  const intStr = int.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return frac ? `${intStr}.${frac}` : intStr;
}

export function splitAddr(a: string): [string, string, string] {
  return [a.slice(0, 6), a.slice(6, -6), a.slice(-6)];
}

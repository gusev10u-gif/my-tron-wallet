export function parseUsdt(s: string): bigint {
  const t = s.replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,6})?$/.test(t)) throw new Error('Неверная сумма');
  const [i, f = ''] = t.split('.');
  return BigInt(i!) * 1_000_000n + BigInt(f.padEnd(6, '0') || '0');
}

/** «12 840,5»: разряды через неразрывный пробел, дробная часть через запятую. */
export function fmt(raw: bigint | string | number, minFrac = 0): string {
  const v = BigInt(raw);
  const int = v / 1_000_000n;
  let frac = (v % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  if (frac.length < minFrac) frac = frac.padEnd(minFrac, '0');
  const intStr = groupDigits(int.toString());
  return frac ? `${intStr},${frac}` : intStr;
}

const groupDigits = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');

/** То, что набрано на клавиатуре («12000,»), с разрядами: запятая и нули в конце остаются видны. */
export function fmtInput(s: string): string {
  const [i = '', f] = s.split(',');
  return groupDigits(i || '0') + (f !== undefined ? `,${f}` : '');
}

/** Ввод суммы с клавиатуры экрана: не больше 9 цифр до запятой и 6 после. */
export function typeAmount(cur: string, key: string): string {
  if (key === 'back') return cur.slice(0, -1);
  if (key === ',') return cur.includes(',') ? cur : `${cur || '0'},`;
  if (!/^\d$/.test(key)) return cur;
  const [i = '', f] = cur.split(',');
  if (f !== undefined) return f.length >= 6 ? cur : cur + key;
  if (i === '0') return key;
  return i.length >= 9 ? cur : cur + key;
}

/** Адрес группами по 4 символа: так его сверяют целиком, а не только начало и конец. */
export function addrGroups(a: string): string[] {
  return a.match(/.{1,4}/g) ?? [];
}

export const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-6)}`;

/** 1 перевод, 2 перевода, 5 переводов */
export function plural(n: number, one: string, few: string, many: string): string {
  const d = n % 10, h = n % 100;
  return d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
}

import { useEffect, useState } from 'react';
import { api } from './api';

/** Курс USDT → RUB с сервера (сервер берёт его у биржи и кэширует). */
let cache: { rub: number; at: number } | null = null;

export function useRubRate(): number | null {
  const [rate, setRate] = useState<number | null>(cache?.rub ?? null);
  useEffect(() => {
    if (cache && Date.now() - cache.at < 5 * 60_000) return;
    api.rate().then((r) => { cache = { rub: r.usdtRub, at: Date.now() }; setRate(r.usdtRub); }).catch(() => undefined);
  }, []);
  return rate;
}

/** «≈ 1 020 000 ₽» по сумме в минимальных единицах USDT (6 знаков). */
export function rub(raw: bigint | string, rate: number | null): string {
  if (rate == null) return '';
  const v = Math.round((Number(BigInt(raw)) / 1e6) * rate);
  return `≈ ${v.toLocaleString('ru-RU').replace(/ /g, ' ')} ₽`;
}

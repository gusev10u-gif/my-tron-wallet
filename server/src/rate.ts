/**
 * Курс USDT → RUB для подписей «≈ … ₽» в Mini App.
 * Основной источник — CoinGecko (рыночный курс tether/rub), запасной — курс доллара ЦБ РФ.
 * Кэш на 5 минут; если оба источника недоступны, отдаём последний известный курс.
 */
export interface RubRate { usdtRub: number; updatedAt: number; source: 'coingecko' | 'cbr' }

const TTL_MS = 5 * 60_000;

export class RateService {
  private cache: RubRate | null = null;
  private inflight: Promise<RubRate> | null = null;

  constructor(private readonly fetchImpl: typeof fetch = fetch, private readonly now: () => number = Date.now) {}

  async get(): Promise<RubRate> {
    if (this.cache && this.now() - this.cache.updatedAt < TTL_MS) return this.cache;
    this.inflight ??= this.refresh().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async refresh(): Promise<RubRate> {
    for (const [source, load] of [['coingecko', () => this.coingecko()], ['cbr', () => this.cbr()]] as const) {
      try {
        const v = await load();
        if (Number.isFinite(v) && v > 1 && v < 10_000) return (this.cache = { usdtRub: v, updatedAt: this.now(), source });
      } catch { /* следующий источник */ }
    }
    if (this.cache) return this.cache;
    throw new Error('Курс рубля сейчас недоступен');
  }

  private async json(url: string): Promise<any> {
    const r = await this.fetchImpl(url, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
  private async coingecko(): Promise<number> {
    const j = await this.json('https://api.coingecko.com/api/v3/simple/price?ids=tether&vs_currencies=rub');
    return Number(j?.tether?.rub);
  }
  private async cbr(): Promise<number> {
    const j = await this.json('https://www.cbr-xml-daily.ru/daily_json.js');
    return Number(j?.Valute?.USD?.Value);
  }
}

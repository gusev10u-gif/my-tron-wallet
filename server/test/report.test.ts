import { describe, expect, it } from 'vitest';
import type { TxRow } from '../src/db.js';
import { groupUsdt, monthReport, monthReportText, REPORT_DAYS } from '../src/report.js';

const OWN = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const OLD = 'TOldWalletAddress';
const NOW = Date.UTC(2026, 11, 23, 10, 0);
let n = 0;
const tx = (time: number, direction: 'in' | 'out', usdt: number, extra: Partial<TxRow> = {}): TxRow => ({
  tx_hash: String(n++), time, direction, counterparty: 'TOther', amount_raw: String(Math.round(usdt * 1e6)),
  fee_sun: null, energy_used: null, status: 'confirmed', block: null, label: null, category: null, note: null,
  suspicious: 0, fail_reason: null, ...extra,
});
const of = (r: ReturnType<typeof monthReport>, day: string) => r.days.find((d) => d.day === day)!.delta;

describe('отчёт за месяц', () => {
  it('остаток на начало + изменения по дням = остаток на конец', () => {
    const r = monthReport([
      tx(Date.UTC(2026, 9, 1), 'in', 1000),
      tx(Date.UTC(2026, 10, 1), 'out', 300),
      tx(Date.UTC(2026, 11, 10, 9), 'in', 500.5),
      tx(Date.UTC(2026, 11, 10, 12), 'out', 100),
      tx(Date.UTC(2026, 11, 23, 9), 'out', 50),
    ], [OWN], 4, NOW);
    expect(r.opening).toBe(700_000_000n);
    expect(r.days).toHaveLength(REPORT_DAYS);
    expect(r.days[0]!.day).toBe('24.11');
    expect(r.days.at(-1)!.day).toBe('23.12');
    expect(of(r, '10.12')).toBe(400_500_000n);
    expect(of(r, '23.12')).toBe(-50_000_000n);
    expect(r.closing).toBe(1_050_500_000n);
  });

  it('границы дней и периода — по местному времени', () => {
    const start = Date.UTC(2026, 10, 23, 20); // 24.11 00:00 в Дубае
    const r = monthReport([tx(start - 1, 'in', 1), tx(start, 'in', 2), tx(Date.UTC(2026, 11, 9, 21), 'in', 4)], [OWN], 4, NOW);
    expect(r.from).toBe(start);
    expect(r.opening).toBe(1_000_000n);
    expect(of(r, '24.11')).toBe(2_000_000n);
    expect(of(r, '10.12')).toBe(4_000_000n);
  });

  it('неподтверждённые, неудачные и переносы между своими адресами остаток не меняют, подозрительные входящие меняют', () => {
    const t = NOW - 3600_000;
    const r = monthReport([
      tx(t, 'out', 10, { status: 'pending' }),
      tx(t, 'out', 20, { status: 'failed' }),
      tx(t, 'out', 30, { internal: 1, counterparty: OWN }),
      tx(t, 'out', 40, { counterparty: OWN }),
      tx(t, 'in', 0.01, { suspicious: 1 }),
    ], [OWN, OLD], 4, NOW);
    expect(r.closing).toBe(10_000n);
  });

  it('текст: суммы без лишних нулей, предупреждение только при расхождении с сетью', () => {
    expect(groupUsdt(1_234_567_500_000n)).toBe('1 234 567.5');
    expect(groupUsdt(-1_000_000_000n)).toBe('−1 000');
    const r = monthReport([tx(0, 'in', 177_435.462997), tx(NOW, 'out', 1500)], [OWN], 4, NOW);
    const ok = monthReportText(r, r.closing, 1);
    expect(ok).toContain('Входящий остаток: <b>177 435.462997</b>');
    expect(ok).toContain('23.12  −1 500');
    expect(ok).toContain('Конечный остаток: <b>175 935.462997</b>');
    expect(ok).not.toContain('⚠️');
    expect(ok.length).toBeLessThan(4096);
    expect(monthReportText(r, r.closing - 5_000_000n, 1)).toContain('расхождение −5.');
    expect(monthReportText(r, null, 1)).toContain('не сверен');
  });
});

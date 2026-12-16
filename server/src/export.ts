import ExcelJS from 'exceljs';
import { parseTgSource, type TxRow } from './db.js';

function tgCells(t: TxRow): string[] {
  const s = parseTgSource(t.tg_source);
  return s ? [s.peerName, s.snippet, s.link] : ['', '', ''];
}
import { formatTrx, formatUsdt } from './money.js';

const HEADERS = ['Дата (UTC)', 'Направление', 'Контрагент', 'Имя контакта', 'Сумма USDT', 'Комиссия TRX', 'Энергия', 'Статус', 'Метка', 'Категория', 'Комментарий', 'Подозрительная', 'Хэш', 'Ссылка', 'Telegram: чат', 'Telegram: сообщение', 'Telegram: ссылка'];

const STATUS: Record<string, string> = { pending: 'отправлено', confirmed: 'подтверждено', failed: 'ошибка' };

export interface ExportRow { cells: (string | number)[] }

function rowsFor(txs: TxRow[], explorerTx: string, contactName: (a: string) => string | null): (string | number)[][] {
  return txs.map((t) => [
    new Date(t.time).toISOString().replace('T', ' ').slice(0, 19),
    t.direction === 'in' ? 'получено' : 'отправлено',
    t.counterparty,
    contactName(t.counterparty) ?? '',
    (t.direction === 'out' ? '-' : '') + formatUsdt(t.amount_raw),
    t.fee_sun != null ? formatTrx(t.fee_sun) : '',
    t.energy_used ?? '',
    STATUS[t.status] ?? t.status,
    t.label ?? '',
    t.category ?? '',
    t.note ?? '',
    t.suspicious ? 'да' : '',
    t.tx_hash,
    explorerTx + t.tx_hash,
    ...tgCells(t),
  ]);
}

export function totals(txs: TxRow[]) {
  let inRaw = 0n, outRaw = 0n, feeSun = 0n;
  for (const t of txs) {
    if (t.status === 'failed') { feeSun += BigInt(t.fee_sun ?? 0); continue; }
    if (t.suspicious) continue;
    // Перенос между своими адресами: не доход и не расход, но комиссия за него настоящая.
    if (t.internal) { feeSun += BigInt(t.fee_sun ?? 0); continue; }
    if (t.direction === 'in') inRaw += BigInt(t.amount_raw);
    else outRaw += BigInt(t.amount_raw);
    if (t.direction === 'out') feeSun += BigInt(t.fee_sun ?? 0);
  }
  return { inRaw, outRaw, feeSun };
}

function csvCell(v: string | number): string {
  let s = String(v);
  // защита от формул при открытии в Excel
  if (/^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-\d/.test(s))) s = "'" + s;
  return /[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(txs: TxRow[], explorerTx: string, contactName: (a: string) => string | null): string {
  const t = totals(txs);
  const lines = [HEADERS, ...rowsFor(txs, explorerTx, contactName)].map((r) => r.map(csvCell).join(','));
  lines.push('');
  lines.push(['Итого получено', formatUsdt(t.inRaw)].map(csvCell).join(','));
  lines.push(['Итого отправлено', formatUsdt(t.outRaw)].map(csvCell).join(','));
  lines.push(['Комиссии TRX', formatTrx(t.feeSun)].map(csvCell).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

export async function toXlsx(txs: TxRow[], explorerTx: string, contactName: (a: string) => string | null): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Транзакции');
  ws.addRow(HEADERS).font = { bold: true };
  for (const r of rowsFor(txs, explorerTx, contactName)) {
    const row = ws.addRow(r);
    const link = String(r[13]);
    row.getCell(14).value = { text: 'Tronscan', hyperlink: link };
    row.getCell(5).value = Number(r[4]);
    row.getCell(5).numFmt = '0.00####';
    if (r[5] !== '') row.getCell(6).value = Number(r[5]);
  }
  const t = totals(txs);
  ws.addRow([]);
  ws.addRow(['Итого получено', '', '', '', Number(formatUsdt(t.inRaw))]).font = { bold: true };
  ws.addRow(['Итого отправлено', '', '', '', Number(formatUsdt(t.outRaw))]).font = { bold: true };
  ws.addRow(['Комиссии TRX', '', '', '', '', Number(formatTrx(t.feeSun))]).font = { bold: true };
  ws.columns.forEach((c, i) => { c.width = [20, 12, 38, 16, 14, 12, 10, 14, 14, 14, 24, 8, 66, 10][i]; });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export function periodRange(period: 'month' | 'year' | 'all', now = new Date()): { from?: number; to?: number; label: string } {
  if (period === 'all') return { label: 'all' };
  if (period === 'month') {
    const from = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    return { from, label: now.toISOString().slice(0, 7) };
  }
  const from = Date.UTC(now.getUTCFullYear(), 0, 1);
  return { from, label: String(now.getUTCFullYear()) };
}

/**
 * Поиск реквизитов для перевода в последних сообщениях переписки:
 * адрес TRON и сумма USDT. Ничего не решает сам — только предлагает, владелец подтверждает.
 */
export interface ChatMessage {
  id: number;
  date: number; // unix ms
  out: boolean; // отправлено владельцем
  text: string;
}

export interface PaymentSuggestion {
  address: string;
  amount: string | null; // "125.5"
  messageId: number;
  date: number;
  fromMe: boolean;
  snippet: string;
}

const ADDR_RE = /\bT[1-9A-HJ-NP-Za-km-z]{33}\b/g;
// число с необязательными пробелами-разделителями тысяч и дробной частью
const NUM = String.raw`(\d{1,3}(?:[  ]\d{3})+|\d+)(?:[.,](\d{1,6}))?`;
const AMOUNT_NEAR_CURRENCY = new RegExp(
  String.raw`(?:\$\s*${NUM})|(?:${NUM}\s*(?:usdt|usd|\$|долл\w*|бакс\w*|юсдт|tether))`,
  'i',
);
const BARE_NUMBER = new RegExp(String.raw`(?:^|[^\w.,])${NUM}(?![\w.,]*\w)`);

function normalizeAmount(int: string, frac?: string): string | null {
  const i = int.replace(/[  ]/g, '');
  if (!/^\d+$/.test(i)) return null;
  const n = Number(i + (frac ? '.' + frac : ''));
  if (!Number.isFinite(n) || n <= 0 || n > 10_000_000) return null;
  return frac ? `${i}.${frac}` : i;
}

export function findAmount(text: string, strict = true): string | null {
  const t = text.replace(ADDR_RE, ' ');
  const m = t.match(AMOUNT_NEAR_CURRENCY);
  if (m) {
    const int = m[1] ?? m[3];
    const frac = m[1] ? m[2] : m[4];
    if (int) return normalizeAmount(int, frac);
  }
  if (strict) return null;
  const b = t.match(BARE_NUMBER);
  return b && b[1] ? normalizeAmount(b[1], b[2]) : null;
}

/**
 * messages — последние сообщения чата в любом порядке.
 * Возвращает варианты от новых к старым: адрес + сумма из того же сообщения,
 * а если там суммы нет — из соседних сообщений (до 3 в любую сторону, сначала с валютой, затем голое число в том же сообщении).
 */
export function extractPaymentSuggestions(messages: ChatMessage[], exclude: string[] = [], limit = 3): PaymentSuggestion[] {
  const msgs = [...messages].sort((a, b) => a.date - b.date || a.id - b.id);
  const out: PaymentSuggestion[] = [];
  const seen = new Set<string>();
  for (let i = msgs.length - 1; i >= 0 && out.length < limit; i--) {
    const m = msgs[i]!;
    const addrs = [...new Set(m.text.match(ADDR_RE) ?? [])].filter((a) => !exclude.includes(a));
    for (const address of addrs) {
      if (seen.has(address)) continue;
      seen.add(address);
      let amount = findAmount(m.text, true);
      for (let d = 1; !amount && d <= 3; d++) {
        for (const j of [i + d, i - d]) {
          const n = msgs[j];
          if (n && !ADDR_RE.test(n.text)) amount = findAmount(n.text, true);
          ADDR_RE.lastIndex = 0;
          if (amount) break;
        }
      }
      amount ??= findAmount(m.text, false);
      out.push({ address, amount, messageId: m.id, date: m.date, fromMe: m.out, snippet: m.text.slice(0, 160) });
      if (out.length >= limit) break;
    }
  }
  return out;
}

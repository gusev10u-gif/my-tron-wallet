/**
 * Прототип для правок: подменяет Telegram WebApp и сервер (/api) фиктивными данными.
 * Никаких реальных ключей, сети и денег. Собирается отдельно: npm run build:demo.
 */
import { encryptSecret } from '../lib/crypto';
import type { Balance, Contact, Peer, Precheck, Settings, State, Suggestion, Tx } from '../lib/api';
import { findSimilar } from '../lib/poison';

// ---------- localStorage может быть недоступен в песочнице ----------
try { localStorage.setItem('__t', '1'); localStorage.removeItem('__t'); } catch {
  const m = new Map<string, string>();
  const mem = {
    getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k), clear: () => m.clear(), key: (i: number) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  };
  Object.defineProperty(window, 'localStorage', { value: mem, configurable: true });
}

// Каждое открытие прототипа начинается с чистого состояния (тема сохраняется).
const theme = localStorage.getItem('theme_mode');
const fresh = sessionStorageGet('demo_fresh') === '1';
for (const k of ['pending_rest_v1', 'pin_failures', 'address']) localStorage.removeItem(k);
if (theme) localStorage.setItem('theme_mode', theme);
function sessionStorageGet(k: string) { try { const v = sessionStorage.getItem(k); sessionStorage.removeItem(k); return v; } catch { return null; } }

export const DEMO_PIN = '123456';
const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const MY = 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH';
const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const A = ['TKTmDqyrLYCk9Bo4yzSKMBKKP8547D1Yhq', 'TN9bP1yTjQ1zuqRx32RXQ5qqswnynh34oy', 'TX2B6vrBw255wyMTSrZgSiVo2N6HLHNfCB', 'TRmL32odAjcT2WKsVpe4SdE5DGCaxYp7qL', 'TJZgpPWadtCp3JwSz2yvkmjDgewtwUBPQ6', 'TLBhYCkNeNf49ZzuPJGw1TV6cYojkBwc2R', 'TEWHmGKUqAJvGFF29f3TDrigefKSg6NVVg'];

// ---------- фиктивные данные ----------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
const H = 3600_000, D = 24 * H, now = Date.now();

const peers: Peer[] = [
  { id: '101', name: 'Алексей Морозов', username: 'alex_m' },
  { id: '102', name: 'Ирина Ковалёва', username: 'irina_k' },
  { id: '103', name: 'Дмитрий', username: null },
  { id: '104', name: 'Марина Сергеевна', username: 'marina_s' },
  { id: '105', name: 'Сергей Опт', username: 'sergey_opt' },
];
// Пара адресов с одинаковыми первыми 4 и последними 4 символами (после T): настоящий и «подделка».
const REAL = 'TPkpJvSTQZJdSdAnyzzxiKNR1aMjA96Ldv';
const FAKE = 'TPkpJt3eTazmPmtCSqo1GNiG7rLTnK6Ldv';
A[2] = REAL;
const contacts: Contact[] = [
  { address: A[0]!, name: 'Алексей', label: 'Личное', trusted: true, created_at: now - 30 * D },
  { address: REAL, name: 'Сергей Опт', label: 'Поставщик', trusted: true, created_at: now - 20 * D },
  { address: A[5]!, name: 'ООО Ромашка', label: 'Клиент', trusted: false, created_at: now - 10 * D },
];
const settings: Settings = { transferLimitUsdt: 1000, feeMode: 'rent' };
const RENT_FEE = 2_800_000; // 2.8 TRX за перевод с арендой
const BURN_FEE = 6_900_000;
const suggest: Record<string, Suggestion[]> = {
  '101': [{ address: A[0]!, amount: '1500', messageId: 501, date: now - 2 * H, fromMe: false, snippet: 'Кидай на TKTmDq… 1500', contactName: 'Алексей', sentBefore: true }],
  '102': [{ address: A[1]!, amount: '10500', messageId: 502, date: now - 5 * H, fromMe: false, snippet: 'Мой адрес TN9bP1…', contactName: null, sentBefore: false }],
  '103': [],
  '104': [{ address: FAKE, amount: '900', messageId: 503, date: now - D, fromMe: false, snippet: 'Новый адрес для оплаты', contactName: null, sentBefore: false }],
  '105': [{ address: A[2]!, amount: '12000', messageId: 504, date: now - 3 * H, fromMe: true, snippet: 'Отправлю 12000 на TPkpJv…', contactName: 'Поставщик', sentBefore: true }],
};

let usdt = 12_840_500_000n; // 12 840.50
let trx = 86_400_000n;      // 86.4 TRX
const tx = (o: Partial<Tx> & Pick<Tx, 'direction' | 'counterparty' | 'amountRaw' | 'time'>): Tx => ({
  hash: hex(), contactName: contacts.find((c) => c.address === o.counterparty)?.name ?? null,
  amount: (Number(o.amountRaw) / 1e6).toString(), feeSun: o.direction === 'out' ? 6_900_000 : null, energyUsed: o.direction === 'out' ? 64_285 : null,
  status: 'confirmed', block: 68_000_000, label: null, category: null, note: 'Пример', suspicious: false, failReason: null, tgSource: null, ...o,
});
const txs: Tx[] = [
  tx({ direction: 'in', counterparty: A[4]!, amountRaw: '2500000000', time: now - 40 * 60_000, note: null }),
  tx({ direction: 'out', counterparty: A[2]!, amountRaw: '4189000000', time: now - 1 * D, category: 'Закупка', note: 'Оплата партии',
    tgSource: { peerId: '105', peerName: 'Сергей Опт', username: 'sergey_opt', messageId: 480, date: now - D - H, fromMe: false, snippet: 'Адрес тот же, TX2B6v…', link: '' } }),
  tx({ direction: 'out', counterparty: A[2]!, amountRaw: '11000000', time: now - 1 * D - 10 * 60_000, category: 'Закупка', note: 'Тест' }),
  tx({ direction: 'in', counterparty: A[5]!, amountRaw: '7000000000', time: now - 3 * D, label: 'Клиент', note: 'Предоплата' }),
  tx({ direction: 'out', counterparty: A[0]!, amountRaw: '1489000000', time: now - 6 * D, note: 'Долг' }),
  tx({ direction: 'out', counterparty: A[0]!, amountRaw: '11000000', time: now - 6 * D - 8 * 60_000, note: 'Тест' }),
  tx({ direction: 'in', counterparty: FAKE, amountRaw: '0', time: now - 2 * D, suspicious: true, note: 'Подозрительный' }),
  tx({ direction: 'in', counterparty: A[6]!, amountRaw: '5000000000', time: now - 12 * D, note: 'Пополнение' }),
];
const sent = new Map<string, number>(); // txId -> время отправки
const feeOf = new Map<string, number>();
let rented = false;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-6)}`;
const fmtU = (raw: string | bigint) => (Number(raw) / 1e6).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 6 }).replace(',', '.');
let trxWarned = false;
function checkTrx() {
  const low = trx < 20_000_000n;
  if (low && !trxWarned) { trxWarned = true; bot(`⛽ На комиссии осталось ${(Number(trx) / 1e6).toFixed(2)} TRX — меньше 20.\nПополните TRX на этот же адрес, иначе отправить USDT не получится.`); }
  if (!low) trxWarned = false;
}

/** Входящий платёж: как его видит наблюдатель на сервере, и сообщение бота. */
function incoming(from: string, amountRaw: bigint) {
  const t = tx({ direction: 'in', counterparty: from, amountRaw: amountRaw.toString(), time: Date.now(), note: null });
  const suspicious = !contacts.some((c) => c.address === from) && (amountRaw === 0n || !!findSimilar(from, [...contacts, { address: MY }]));
  t.suspicious = suspicious;
  txs.push(t);
  usdt += amountRaw;
  const name = t.contactName;
  const who = name ? `${name} (${short(from)})` : short(from);
  bot(suspicious
    ? `⚠️ Подозрительный входящий перевод ${fmtU(amountRaw)} USDT от ${who}.\nАдрес похож на один из ваших — это может быть подмена адреса. Не копируйте его из истории.`
    : `⬇️ Получено ${fmtU(amountRaw)} USDT\nОт: ${who}\nБаланс: ${fmtU(usdt)} USDT`, t.hash);
  window.dispatchEvent(new Event('wallet:refresh'));
}

function state(): State {
  return { network: 'mainnet', usdtContract: USDT, explorerTx: 'https://tronscan.org/#/transaction/', address: MY, trxLowThreshold: 20, transferLimitUsdt: settings.transferLimitUsdt };
}
function balance(): Balance {
  return { usdtRaw: usdt.toString(), trxSun: trx.toString(), activated: true, energyPriceSun: 100, typicalFeeSun: BURN_FEE,
    transfersLeft: Number(trx / BigInt(BURN_FEE)), rentFeeSun: RENT_FEE, transfersLeftRent: Number(trx / BigInt(RENT_FEE)) };
}
function precheck(to: string, amount: bigint): Precheck {
  const sentBefore = txs.some((t) => t.direction === 'out' && t.counterparty === to);
  const activated = to !== A[3];
  const fee = activated ? BURN_FEE : 13_500_000;
  const known = [...contacts.map((c) => ({ address: c.address, name: c.name as string | null })),
    ...txs.filter((t) => t.direction === 'out').map((t) => ({ address: t.counterparty, name: t.contactName }))];
  const sim = findSimilar(to, known);
  const c = contacts.find((x) => x.address === to);
  return { energy: activated ? 64_285 : 130_285, feeSun: fee, feeLimitSun: 30_000_000, trxSun: trx.toString(), usdtRaw: usdt.toString(),
    enoughTrx: trx >= BigInt(fee), enoughUsdt: usdt >= amount, newRecipient: !sentBefore, recipientActivated: activated,
    contactName: c?.name ?? null, rentFeeSun: activated ? RENT_FEE : RENT_FEE * 2, trusted: !!c?.trusted, similarTo: sim };
}

type R = { status?: number; body: unknown; delay?: number };
async function route(method: string, url: URL, body: any): Promise<R> {
  const p = url.pathname.replace(/^.*\/api/, '');
  const q = url.searchParams;
  if (p === '/state') return { body: state() };
  if (p === '/wallet') return { body: { address: body.address } };
  if (p === '/balance') return { body: balance() };
  if (p === '/transactions' && method === 'GET') {
    let r = [...txs].sort((a, b) => b.time - a.time);
    if (q.get('uncommented')) r = r.filter((t) => !t.note && t.status === 'confirmed');
    if (q.get('direction')) r = r.filter((t) => t.direction === q.get('direction'));
    if (q.get('from')) r = r.filter((t) => t.time >= Number(q.get('from')));
    const s = q.get('q')?.toLowerCase();
    if (s) r = r.filter((t) => [t.counterparty, t.contactName, t.label, t.note, t.category, t.amount].some((x) => x?.toLowerCase().includes(s)));
    return { body: r.slice(0, Number(q.get('limit') ?? 500)) };
  }
  const m = p.match(/^\/transactions\/([0-9a-f]+)(\/tg-forward)?$/);
  if (m) {
    const t = txs.find((x) => x.hash === m[1]);
    if (!t) return { status: 404, body: { error: 'Нет такой транзакции' } };
    if (m[2]) return { body: { ok: true }, delay: 600 };
    Object.assign(t, body);
    return { body: t };
  }
  if (p === '/contacts' && method === 'GET') return { body: contacts };
  if (p === '/contacts' && method === 'POST') {
    const c = contacts.find((x) => x.address === body.address);
    const v = { address: body.address, name: body.name, label: body.label ?? c?.label ?? null, trusted: body.trusted ?? c?.trusted ?? false, created_at: c?.created_at ?? Date.now() };
    if (c) Object.assign(c, v); else contacts.push(v);
    for (const t of txs) if (t.counterparty === body.address) t.contactName = body.name;
    return { body: { ok: true } };
  }
  if (p.startsWith('/contacts/') && method === 'DELETE') {
    const a = p.split('/').pop()!; const i = contacts.findIndex((x) => x.address === a);
    if (i >= 0) contacts.splice(i, 1);
    for (const t of txs) if (t.counterparty === a) t.contactName = null;
    return { body: { ok: true } };
  }
  if (p === '/settings' && method === 'GET') return { body: settings };
  if (p === '/rate') return { body: { usdtRub: 79.6, updatedAt: Date.now() } };
  if (p === '/settings') { Object.assign(settings, body); return { body: settings }; }
  if (p === '/energy/rent') { rented = true; return { body: { ok: true, priceSun: RENT_FEE }, delay: 1500 }; }
  if (p === '/ref-block') return { body: { ref_block_bytes: 'a1b2', ref_block_hash: '0123456789abcdef', expiration: Date.now() + 60_000, timestamp: Date.now() } };
  if (p === '/precheck') return { body: precheck(q.get('to')!, BigInt(q.get('amount')!)), delay: 500 };
  if (p === '/tg/status') return { body: { connected: true } };
  if (p === '/tg/recent') return { body: peers };
  if (p.startsWith('/tg/suggest/')) return { body: suggest[p.split('/').pop()!] ?? [], delay: 700 };
  if (p === '/tg/test-notice') return { body: { ok: true, text: 'Проверь тест 11 USDT' }, delay: 500 };
  if (p === '/tg/tx-link') {
    const t = txs.find((x) => x.hash === body.txId);
    const peer = peers.find((x) => x.id === body.id);
    const all = txs.filter((x) => x.direction === 'out' && x.counterparty === t?.counterparty && Date.now() - x.time < 15 * 60_000);
    const total = all.reduce((s, x) => s + BigInt(x.amountRaw), 0n);
    const text = `Отправил ${fmtU(total)} USDT\nhttps://tronscan.org/#/transaction/${body.txId}`;
    setTimeout(() => bot(`Сообщение ушло ${peer?.name ?? ''} от вашего имени:\n\n${text}`), 400);
    return { body: { ok: true, text }, delay: 600 };
  }
  if (p === '/tg/send-address') return { body: { ok: true }, delay: 500 };
  if (p === '/broadcast') {
    const raw = body.tx.raw_data?.contract?.[0]?.parameter?.value?.data as string | undefined;
    // data = a9059cbb + адрес(32 байта) + сумма(32 байта)
    const amt = raw ? BigInt('0x' + raw.slice(72, 136)) : 0n;
    const toHex = raw ? '41' + raw.slice(32, 72) : '';
    const to = toHex ? hexToBase58(toHex) : A[0]!;
    const id = body.tx.txID as string;
    sent.set(id, Date.now());
    usdt -= amt; trx -= BigInt(rented ? RENT_FEE : BURN_FEE);
    feeOf.set(id, rented ? RENT_FEE : BURN_FEE); rented = false;
    txs.push(tx({ hash: id, direction: 'out', counterparty: to, amountRaw: amt.toString(), time: Date.now(), status: 'pending', note: null }));
    return { body: { txID: id }, delay: 800 };
  }
  if (p.startsWith('/tx-status/')) {
    const id = p.split('/').pop()!;
    const t = txs.find((x) => x.hash === id);
    const done = Date.now() - (sent.get(id) ?? 0) > 5000;
    if (t && done && t.status === 'pending') {
      t.status = 'confirmed'; t.feeSun = feeOf.get(id) ?? BURN_FEE;
      bot(`✅ Отправлено ${fmtU(t.amountRaw)} USDT → ${t.contactName ?? short(t.counterparty)}\nКомиссия: ${(t.feeSun / 1e6).toFixed(2)} TRX`, id);
      checkTrx();
    }
    return { body: { status: done ? 'confirmed' : 'pending', feeSun: 6_900_000 } };
  }
  if (p === '/export/send') return { body: { ok: true }, delay: 900 };
  return { status: 404, body: { error: 'Нет в прототипе: ' + p } };
}

import { TronWeb } from 'tronweb';
const hexToBase58 = (h: string) => TronWeb.address.fromHex(h);

const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
  if (!url.pathname.includes('/api/')) return realFetch(input, init);
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  const r = await route(method, url, body);
  await sleep(r.delay ?? 150);
  return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
};

// ---------- окна вместо Telegram showAlert / showConfirm ----------
function dialog(msg: string, buttons: Array<{ t: string; v: boolean; primary?: boolean }>): Promise<boolean> {
  return new Promise((res) => {
    const wrap = document.createElement('div');
    wrap.className = 'demo-dlg';
    const box = document.createElement('div');
    const p = document.createElement('p');
    p.textContent = msg;
    const row = document.createElement('div');
    for (const b of buttons) {
      const el = document.createElement('button');
      el.textContent = b.t;
      if (!b.primary) el.className = 'secondary';
      el.onclick = () => { wrap.remove(); res(b.v); };
      row.append(el);
    }
    box.append(p, row);
    wrap.append(box);
    document.body.append(wrap);
  });
}
function openLink(href: string) {
  const a = document.createElement('a');
  a.href = href; a.target = '_blank'; a.rel = 'noopener';
  document.body.append(a); a.click(); a.remove();
}

// ---------- Face ID: в прототипе вместо сканера окно с подтверждением ----------
function bioMgr() {
  let token = '';
  const m = {
    isInited: true, isBiometricAvailable: true, isAccessGranted: false, isBiometricTokenSaved: false, biometricType: 'face' as const,
    init: (cb?: () => void) => cb?.(),
    requestAccess: (_p: { reason?: string }, cb?: (g: boolean) => void) => { m.isAccessGranted = true; cb?.(true); },
    authenticate: (p: { reason?: string }, cb?: (ok: boolean, t?: string) => void) => {
      void dialog(`Face ID\n${p.reason ?? ''}\n\n(в прототипе — имитация сканирования лица)`, [{ t: 'Отмена', v: false }, { t: 'Посмотреть в камеру', v: true, primary: true }])
        .then((ok) => cb?.(ok, ok ? token : undefined));
    },
    updateBiometricToken: (t: string, cb?: (ok: boolean) => void) => { token = t; m.isBiometricTokenSaved = !!t; cb?.(true); },
  };
  return m;
}

// ---------- защищённое хранилище: сид прототипа, зашифрованный PIN 123456 ----------
const secure = new Map<string, string>();
let seeded: Promise<void> | null = null;
const ensureSeed = () => (seeded ??= fresh ? Promise.resolve() : encryptSecret(MNEMONIC, DEMO_PIN, { N: 2 ** 12, r: 8, p: 1 }).then((b) => { secure.set('seed_mainnet_v1', JSON.stringify(b)); }));

window.Telegram = {
  WebApp: {
    initData: 'demo', version: '9.1', platform: 'demo', colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    isVersionAtLeast: () => true, ready() {}, expand() {}, close() {},
    showAlert: (msg, cb) => { void dialog(msg, [{ t: 'OK', v: true, primary: true }]).then(() => cb?.()); },
    showConfirm: (msg, cb) => { void dialog(msg, [{ t: 'Отмена', v: false }, { t: 'OK', v: true, primary: true }]).then(cb); },
    openLink, openTelegramLink: openLink,
    HapticFeedback: { notificationOccurred() {} },
    BiometricManager: bioMgr(),
    SecureStorage: {
      getItem: (k, cb) => { void ensureSeed().then(() => cb(null, secure.get(k) ?? null)); },
      setItem: (k, v, cb) => { secure.set(k, v); cb?.(null, true); },
      removeItem: (k, cb) => { secure.delete(k); cb?.(null, true); },
      restoreItem: (_k, cb) => cb?.(null),
      clear: (cb) => { secure.clear(); cb?.(null, true); },
    },
  },
};

// ---------- сообщения бота (как уведомление Telegram) ----------
const BOT_ICON = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" rx="20" fill="#0B0B0B"/><path d="M11 15h16a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H11a2 2 0 0 1-2-2V17a2 2 0 0 1 2-2zm0 0 12-4v4M25 22.5h2" fill="none" stroke="#FF7A1A" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>');
function bot(text: string, txHash?: string) {
  const el = document.createElement('div');
  el.className = 'demo-bot';
  const img = document.createElement('img'); img.src = BOT_ICON; img.alt = '';
  const body = document.createElement('div');
  const head = document.createElement('div'); head.className = 'h';
  head.innerHTML = '<b>USDT Кошелёк</b><span>бот · сейчас</span>';
  const p = document.createElement('p'); p.textContent = text;
  body.append(head, p);
  const row = document.createElement('div'); row.className = 'b';
  if (txHash) { const a = document.createElement('a'); a.textContent = 'Tronscan'; a.href = 'https://tronscan.org/#/transaction/' + txHash; a.target = '_blank'; a.rel = 'noopener'; row.append(a); }
  const open = document.createElement('button'); open.textContent = 'Открыть кошелёк'; open.onclick = () => { el.remove(); location.hash = '#/'; };
  const x = document.createElement('button'); x.textContent = 'Закрыть'; x.onclick = () => el.remove();
  row.append(open, x);
  body.append(row);
  el.append(img, body);
  const st = document.querySelector('.demo-stack');
  st?.prepend(el);
  while (st && st.children.length > 2) st.lastElementChild!.remove();
  setTimeout(() => el.remove(), 9_000);
}

// ---------- панель прототипа ----------
function panel() {
  const el = document.createElement('div');
  el.className = 'demo-bar';
  el.innerHTML = '<span>PIN <b>123456</b></span>';
  const stack = document.createElement('div'); stack.className = 'demo-stack'; document.body.append(stack);
  const mk = (t: string, fn: () => void) => { const b = document.createElement('button'); b.textContent = t; b.onclick = fn; el.append(b); };
  const sim = document.createElement('select');
  sim.innerHTML = '<option value="">Событие…</option><option value="in">Входящий 2 500 USDT</option><option value="in2">Входящий от контакта</option><option value="dust">Подозрительный 0 USDT</option><option value="lowtrx">Мало TRX</option><option value="trx">Пополнить 100 TRX</option>';
  sim.onchange = () => {
    const v = sim.value; sim.value = '';
    if (v === 'in') incoming(A[4]!, 2_500_000_000n);
    if (v === 'in2') incoming(A[5]!, 780_000_000n);
    if (v === 'dust') incoming(FAKE, 0n);
    if (v === 'lowtrx') { trx = 9_200_000n; checkTrx(); window.dispatchEvent(new Event('wallet:refresh')); }
    if (v === 'trx') { trx += 100_000_000n; checkTrx(); bot('⬇️ Получено 100 TRX на комиссии'); window.dispatchEvent(new Event('wallet:refresh')); }
  };
  el.append(sim);

  mk('Сначала', () => { location.hash = ''; location.reload(); });
  mk('Новый', () => { try { sessionStorage.setItem('demo_fresh', '1'); } catch { /* */ } location.hash = ''; location.reload(); });
  document.body.prepend(el);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', panel); else panel();

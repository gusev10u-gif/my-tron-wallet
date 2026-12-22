import { tg } from './telegram';
import type { RefBlock, SignedTx } from './wallet';

export interface State {
  network: 'nile' | 'mainnet';
  usdtContract: string;
  explorerTx: string;
  address: string | null;
  trxLowThreshold: number;
  transferLimitUsdt: number;
  /** Номер текущего адреса в сид-фразе: 0 — первый, после каждой плановой смены +1 */
  walletIndex: number;
  /** Час (UTC), когда бот присылает ночную копию базы; null — копии выключены */
  backupHourUtc?: number | null;
}
/** Адрес кошелька: текущий или один из прежних (после плановой смены). */
export interface WalletInfo {
  address: string;
  index: number;
  status: 'active' | 'receiving' | 'closed';
  createdAt: number;
  archivedAt: number | null;
  /** До этого момента старый адрес «на приёме»: входящие на него бот сразу показывает и предлагает перенести */
  receiveUntil: number | null;
  usdtRaw: string | null;
  trxSun: string | null;
}
export interface WalletsView {
  wallets: WalletInfo[];
  /** Напоминать о смене адреса через столько дней (0 — не напоминать) */
  rotateEveryDays: number;
  /** Адрес пора сменить по сроку */
  rotateDue: boolean;
}
/** Что и как переносится со старого адреса на текущий. */
export interface SweepPlan {
  from: string; to: string;
  usdtRaw: string; trxSun: string;
  /** Энергия на перевод USDT и цена её аренды (null — аренда недоступна, комиссия сжиганием) */
  energy: number; rentFeeSun: number | null; burnFeeSun: number; feeLimitSun: number;
  /** Сколько TRX перевести сейчас; keepSun остаётся на старом адресе на комиссии за будущие переносы */
  trxMoveSun: string; keepSun: string;
  /** Текущий адрес ещё не активирован: первый перевод TRX его активирует (≈1,1 TRX) */
  toActivated: boolean;
}
export interface Balance {
  usdtRaw: string; trxSun: string; activated: boolean; energyPriceSun: number; typicalFeeSun: number; transfersLeft: number;
  /** Комиссия перевода с арендой энергии (sun) или null; переводов хватит с арендой */
  rentFeeSun: number | null; transfersLeftRent: number | null;
  /** Остаток предоплаченного баланса у сервиса аренды (sun), если известен */
  rentBalanceSun?: number | null;
  /** Сколько сообщений бота не удаётся доставить в Telegram дольше двух минут */
  undeliveredNotices?: number;
}
export interface Tx {
  hash: string; time: number; direction: 'in' | 'out'; counterparty: string; contactName: string | null;
  amount: string; amountRaw: string; feeSun: number | null; energyUsed: number | null;
  status: 'pending' | 'confirmed' | 'failed'; block: number | null;
  label: string | null; category: string | null; note: string | null; suspicious: boolean; failReason: string | null;
  tgSource: TgSource | null;
  /** Перенос между своими адресами (плановая смена): не доход и не расход */
  internal?: boolean;
  /** Свой адрес, к которому относится операция */
  wallet?: string | null;
}
export interface TgSource { peerId: string; peerName: string; username: string | null; messageId: number; date: number; fromMe: boolean; snippet: string; link: string }
export interface Precheck {
  energy: number; feeSun: number; feeLimitSun: number; trxSun: string; usdtRaw: string;
  enoughTrx: boolean; enoughUsdt: boolean; newRecipient: boolean; recipientActivated: boolean; contactName: string | null;
  /** Цена аренды энергии на один перевод (sun) или null, если аренда сейчас недоступна */
  rentFeeSun: number | null;
  /** Адрес в белом списке (контакт с отметкой «доверенный») */
  trusted: boolean;
  /** Похож на адрес из контактов или истории, но не совпадает: возможна подмена */
  similarTo: { address: string; name: string | null } | null;
}
export interface TrxPrecheck {
  feeSun: number; trxSun: string; enough: boolean; recipientActivated: boolean; contactName: string | null; trusted: boolean;
  similarTo: { address: string; name: string | null } | null;
}
export type FeeMode = 'rent' | 'burn';
export interface Settings { transferLimitUsdt: number; feeMode: FeeMode }
export interface Peer { id: string; name: string; username: string | null }
export interface Suggestion { address: string; amount: string | null; messageId: number; date: number; fromMe: boolean; snippet: string; contactName: string | null; sentBefore: boolean }
export interface Contact { address: string; name: string; label: string | null; trusted: boolean; created_at: number }

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) { super(message); }
}

const initData = () => tg?.initData || (import.meta.env.DEV ? (import.meta.env.VITE_DEV_INIT_DATA as string | undefined) ?? '' : '');

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`./api${path}`, {
    method,
    headers: { authorization: `tma ${initData()}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, json.error ?? `HTTP ${res.status}`, json);
  return json as T;
}

export const api = {
  state: () => call<State>('GET', '/state'),
  setWallet: (address: string, replace = false, index = 0) => call<{ address: string }>('POST', '/wallet', { address, replace, index }),
  wallets: () => call<WalletsView>('GET', '/wallets'),
  /** Сделать новым текущим адрес следующего номера; старый уходит «на приём» на receiveDays дней. */
  rotate: (address: string, index: number, receiveDays: number) => call<WalletsView>('POST', '/wallets/rotate', { address, index, receiveDays }),
  rotateSettings: (rotateEveryDays: number) => call<WalletsView>('PATCH', '/wallets/settings', { rotateEveryDays }),
  sweepPlan: (from: string) => call<SweepPlan>('GET', `/sweep/plan?from=${from}`),
  /** Перевод со старого адреса на текущий: сервер принимает только перевод на текущий адрес. */
  sweepBroadcast: (tx: SignedTx, kind: 'usdt' | 'trx') => call<{ txID: string }>('POST', '/sweep/broadcast', { tx, kind }),
  balance: () => call<Balance>('GET', '/balance'),
  transactions: (q: Record<string, string | number | undefined> = {}) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') p.set(k, String(v));
    return call<Tx[]>('GET', `/transactions?${p}`);
  },
  updateTx: (hash: string, b: { label?: string | null; category?: string | null; note?: string | null }) =>
    call<Tx>('PATCH', `/transactions/${hash}`, b),
  contacts: () => call<Contact[]>('GET', '/contacts'),
  addContact: (address: string, name: string, extra: { label?: string | null; trusted?: boolean } = {}) =>
    call('POST', '/contacts', { address, name, ...extra }),
  deleteContact: (address: string) => call('DELETE', `/contacts/${address}`),
  settings: () => call<Settings>('GET', '/settings'),
  rate: () => call<{ usdtRub: number; updatedAt: number }>('GET', '/rate'),
  saveSettings: (b: Partial<Settings>) => call<Settings>('PATCH', '/settings', b),
  /** Арендовать энергию на свой адрес перед переводом. Возвращает, когда энергия уже начислена. */
  rentEnergy: (energy: number, from?: string) => call<{ ok: true; priceSun: number }>('POST', '/energy/rent', { energy, from }),
  refBlock: () => call<RefBlock>('GET', '/ref-block'),
  trxPrecheck: (to: string, amountSun: bigint) => call<TrxPrecheck>('GET', `/trx/precheck?to=${to}&amount=${amountSun}`),
  trxBroadcast: (tx: SignedTx) => call<{ txID: string }>('POST', '/trx/broadcast', { tx }),
  trxStatus: (hash: string) => call<{ status: 'pending' | 'confirmed' | 'failed'; failReason?: string | null; feeSun?: number | null }>('GET', `/trx/status/${hash}`),
  precheck: (to: string, amountRaw: bigint) => call<Precheck>('GET', `/precheck?to=${to}&amount=${amountRaw}`),
  tgStatus: () => call<{ connected: boolean }>('GET', '/tg/status'),
  tgRecent: () => call<Peer[]>('GET', '/tg/recent'),
  tgSuggest: (id: string) => call<Suggestion[]>('GET', `/tg/suggest/${id}`),
  tgForwardSource: (hash: string) => call<{ ok: true }>('POST', `/transactions/${hash}/tg-forward`),
  tgTestNotice: (id: string, txId: string) => call<{ ok: true; text: string }>('POST', '/tg/test-notice', { id, txId }),
  /** Сообщение собеседнику после перевода: сумма итоговой транзакции (без теста) и ссылка Tronscan. Текст собирает сервер. */
  tgSendTxLink: (id: string, txId: string) => call<{ ok: true; text: string }>('POST', '/tg/tx-link', { id, txId }),
  tgSendAddress: (id: string) => call<{ ok: true }>('POST', '/tg/send-address', { id }),
  txStatus: (hash: string) => call<{ status: 'pending' | 'confirmed' | 'failed'; failReason?: string | null; feeSun?: number | null }>('GET', `/tx-status/${hash}`),
  broadcast: (tx: SignedTx, source?: { peerId: string; messageId: number }) => call<{ txID: string }>('POST', '/broadcast', { tx, source }),
  /** Файл приходит в чат с ботом: скачивание внутри Telegram WebView ненадёжно. */
  exportToChat: (format: 'csv' | 'xlsx', period: 'month' | 'year' | 'all') =>
    call<{ ok: true }>('POST', '/export/send', { format, period }),
};

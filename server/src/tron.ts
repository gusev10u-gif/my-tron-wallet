import { TronWeb, Trx, utils } from 'tronweb';
import { createHash } from 'node:crypto';

export const TRANSFER_SELECTOR = 'a9059cbb'; // transfer(address,uint256)

export function isTronAddress(a: unknown): a is string {
  return typeof a === 'string' && /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a) && TronWeb.isAddress(a);
}
export function toHex41(base58: string): string {
  return TronWeb.address.toHex(base58).toLowerCase();
}
export function fromHex41(hex: string): string {
  return TronWeb.address.fromHex(hex.startsWith('41') ? hex : '41' + hex);
}

/** ABI-кодирование transfer(to, amount) */
export function encodeTransfer(to: string, amount: bigint): string {
  const addr = toHex41(to).slice(2).padStart(64, '0');
  const amt = amount.toString(16).padStart(64, '0');
  return TRANSFER_SELECTOR + addr + amt;
}

export function decodeTransfer(dataHex: string): { to: string; amount: bigint } | null {
  const d = dataHex.toLowerCase().replace(/^0x/, '');
  if (!d.startsWith(TRANSFER_SELECTOR) || d.length !== 8 + 128) return null;
  const addrWord = d.slice(8, 72);
  if (!/^0{24}/.test(addrWord)) return null;
  const to = fromHex41('41' + addrWord.slice(24));
  const amount = BigInt('0x' + d.slice(72));
  return { to, amount };
}

export interface RefBlock {
  ref_block_bytes: string;
  ref_block_hash: string;
  expiration: number;
  timestamp: number;
}

export interface Trc20Transfer {
  transaction_id: string;
  block_timestamp: number;
  from: string;
  to: string;
  value: string;
  token_info?: { address: string };
}

export interface AccountState {
  activated: boolean;
  trxSun: bigint;
  usdtRaw: bigint;
}

export interface TxInfo {
  found: boolean;
  blockNumber?: number;
  blockTimestamp?: number;
  feeSun?: number;
  energyUsage?: number;
  success?: boolean;
  failReason?: string;
}

/** Тонкий клиент TronGrid HTTP API. Ключ API остаётся на сервере. */
export class TronGridError extends Error {
  constructor(readonly path: string, readonly status: number, readonly retryAfterMs?: number) {
    super(`TronGrid ${path}: HTTP ${status}`);
  }
}

export class TronClient {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey?: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly retries = 3,
    private readonly retryBaseMs = 1500,
    private readonly accountCacheMs = 5000,
  ) {}

  private readonly accountCache = new Map<string, { at: number; v: Promise<AccountState> }>();

  private async req<T>(path: string, body?: unknown): Promise<T> {
    // TronGrid без ключа быстро отвечает 429: повторяем с паузой, затем сдаёмся.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.reqOnce<T>(path, body);
      } catch (e) {
        if (!(e instanceof TronGridError) || e.status !== 429 || attempt >= this.retries) throw e;
        await new Promise((r) => setTimeout(r, e.retryAfterMs ?? this.retryBaseMs * 2 ** attempt));
      }
    }
  }

  private async reqOnce<T>(path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.apiKey) headers['TRON-PRO-API-KEY'] = this.apiKey;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await this.fetchImpl(this.baseUrl + path, {
      method: body !== undefined ? 'POST' : 'GET',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const ra = Number(res.headers?.get?.('retry-after'));
      throw new TronGridError(path.split('?')[0]!, res.status, Number.isFinite(ra) && ra > 0 ? Math.min(ra, 10) * 1000 : undefined);
    }
    return (await res.json()) as T;
  }

  /** Кэш на несколько секунд: наблюдатель, бот и Mini App часто спрашивают одно и то же. */
  getAccount(address: string, usdtContract: string): Promise<AccountState> {
    const key = address + ':' + usdtContract;
    const hit = this.accountCache.get(key);
    if (hit && Date.now() - hit.at < this.accountCacheMs) return hit.v;
    const v = this.fetchAccount(address, usdtContract);
    this.accountCache.set(key, { at: Date.now(), v });
    v.catch(() => this.accountCache.delete(key));
    return v;
  }

  private async fetchAccount(address: string, usdtContract: string): Promise<AccountState> {
    try {
      return await this.fetchAccountV1(address, usdtContract);
    } catch (e) {
      // /v1 у TronGrid ограничивается строже: при 429 берём то же самое через API полной ноды.
      if (!(e instanceof TronGridError) || e.status !== 429) throw e;
      return this.fetchAccountNode(address, usdtContract);
    }
  }

  private async fetchAccountNode(address: string, usdtContract: string): Promise<AccountState> {
    const acc = await this.reqOnce<{ address?: string; balance?: number }>('/wallet/getaccount', { address, visible: true });
    if (!acc.address) return { activated: false, trxSun: 0n, usdtRaw: 0n };
    const r = await this.reqOnce<{ constant_result?: string[]; result?: { result?: boolean } }>('/wallet/triggerconstantcontract', {
      owner_address: address,
      contract_address: usdtContract,
      function_selector: 'balanceOf(address)',
      parameter: toHex41(address).slice(2).padStart(64, '0'),
      visible: true,
    });
    const hex = r.constant_result?.[0];
    return { activated: true, trxSun: BigInt(acc.balance ?? 0), usdtRaw: hex ? BigInt('0x' + hex) : 0n };
  }

  private async fetchAccountV1(address: string, usdtContract: string): Promise<AccountState> {
    const r = await this.req<{ data?: Array<{ balance?: number; trc20?: Array<Record<string, string>> }> }>(
      `/v1/accounts/${address}`,
    );
    const acc = r.data?.[0];
    if (!acc) return { activated: false, trxSun: 0n, usdtRaw: 0n };
    let usdt = 0n;
    for (const t of acc.trc20 ?? []) if (t[usdtContract] !== undefined) usdt = BigInt(t[usdtContract]!);
    return { activated: true, trxSun: BigInt(acc.balance ?? 0), usdtRaw: usdt };
  }

  /** Подтверждённые TRC20-переводы токена на/с адреса, начиная с minTimestamp (мс), от старых к новым. */
  async getTrc20Transfers(address: string, contract: string, minTimestamp: number): Promise<Trc20Transfer[]> {
    const out: Trc20Transfer[] = [];
    let fingerprint: string | undefined;
    for (let page = 0; page < 50; page++) {
      const q = new URLSearchParams({
        only_confirmed: 'true',
        limit: '200',
        contract_address: contract,
        min_timestamp: String(minTimestamp),
        order_by: 'block_timestamp,asc',
      });
      if (fingerprint) q.set('fingerprint', fingerprint);
      const r = await this.req<{ data?: Trc20Transfer[]; meta?: { fingerprint?: string } }>(
        `/v1/accounts/${address}/transactions/trc20?${q}`,
      );
      out.push(...(r.data ?? []));
      fingerprint = r.meta?.fingerprint;
      if (!fingerprint || !r.data?.length) break;
    }
    return out;
  }

  async getTxInfo(txId: string): Promise<TxInfo> {
    const r = await this.req<{
      id?: string;
      blockNumber?: number;
      blockTimeStamp?: number;
      fee?: number;
      receipt?: { energy_usage_total?: number; result?: string; energy_fee?: number; net_fee?: number };
      result?: string;
      resMessage?: string;
    }>('/wallet/gettransactioninfobyid', { value: txId });
    if (!r.id) return { found: false };
    const contractResult = r.receipt?.result;
    const success = r.result !== 'FAILED' && (contractResult === undefined || contractResult === 'SUCCESS');
    return {
      found: true,
      blockNumber: r.blockNumber,
      blockTimestamp: r.blockTimeStamp,
      feeSun: r.fee ?? 0,
      energyUsage: r.receipt?.energy_usage_total ?? 0,
      success,
      failReason: success
        ? undefined
        : contractResult ?? (r.resMessage ? Buffer.from(r.resMessage, 'hex').toString('utf8') : 'FAILED'),
    };
  }

  async getRefBlock(): Promise<RefBlock> {
    const { block_header, blockID } = await this.req<{
      blockID: string;
      block_header: { raw_data: { number: number; timestamp: number } };
    }>('/wallet/getblock', { detail: false });
    const { number, timestamp } = block_header.raw_data;
    return {
      ref_block_bytes: number.toString(16).slice(-4).padStart(4, '0'),
      ref_block_hash: blockID.slice(16, 32),
      expiration: timestamp + 60_000,
      timestamp,
    };
  }

  async broadcast(tx: SignedTx): Promise<{ ok: boolean; message?: string }> {
    const r = await this.req<{ result?: boolean; code?: string; message?: string }>(
      '/wallet/broadcasttransaction',
      tx,
    );
    if (r.result) return { ok: true };
    const msg = r.message && /^[0-9a-f]+$/i.test(r.message) ? Buffer.from(r.message, 'hex').toString('utf8') : r.message;
    return { ok: false, message: [r.code, msg].filter(Boolean).join(': ') };
  }

  /** Сколько энергии съест transfer(to, amount) с нашего адреса. */
  async estimateTransferEnergy(from: string, to: string, amount: bigint, usdtContract: string): Promise<number> {
    const data = encodeTransfer(to, amount);
    const r = await this.req<{ energy_used?: number; result?: { result?: boolean; message?: string } }>(
      '/wallet/triggerconstantcontract',
      {
        owner_address: from,
        contract_address: usdtContract,
        function_selector: 'transfer(address,uint256)',
        parameter: data.slice(8),
        visible: true,
      },
    );
    if (!r.result?.result) throw new Error('Не удалось оценить энергию');
    return r.energy_used ?? 0;
  }

  private energyPrice: { at: number; v: number } | null = null;

  /** Цена энергии меняется редко (решением сети): держим 10 минут. */
  async getEnergyPriceSun(): Promise<number> {
    if (this.energyPrice && Date.now() - this.energyPrice.at < 600_000) return this.energyPrice.v;
    const v = await this.fetchEnergyPrice();
    this.energyPrice = { at: Date.now(), v };
    return v;
  }

  private async fetchEnergyPrice(): Promise<number> {
    const r = await this.req<{ chainParameter: Array<{ key: string; value?: number }> }>('/wallet/getchainparameters');
    return r.chainParameter.find((p) => p.key === 'getEnergyFee')?.value ?? 100;
  }

  async getResources(address: string): Promise<{ energy: number; bandwidth: number }> {
    const r = await this.req<{
      freeNetLimit?: number; freeNetUsed?: number; NetLimit?: number; NetUsed?: number;
      EnergyLimit?: number; EnergyUsed?: number;
    }>('/wallet/getaccountresource', { address, visible: true });
    return {
      energy: Math.max(0, (r.EnergyLimit ?? 0) - (r.EnergyUsed ?? 0)),
      bandwidth: Math.max(0, (r.freeNetLimit ?? 0) - (r.freeNetUsed ?? 0)) + Math.max(0, (r.NetLimit ?? 0) - (r.NetUsed ?? 0)),
    };
  }
}

export interface SignedTx {
  txID: string;
  raw_data_hex: string;
  raw_data: Record<string, unknown>;
  signature: string[];
  visible?: boolean;
}

export interface VerifiedTransfer {
  txID: string;
  to: string;
  amount: bigint;
  expiration: number;
}

/**
 * Проверяет подписанную транзакцию из Mini App перед отправкой в сеть:
 * это перевод именно USDT, именно с нашего адреса, подпись наша, txID совпадает с данными.
 * Источник истины — raw_data_hex (то, что реально подписано), а не JSON raw_data.
 */
export function verifySignedTransfer(tx: SignedTx, wallet: string, usdtContract: string, now = Date.now()): VerifiedTransfer {
  if (!tx || typeof tx.raw_data_hex !== 'string' || !/^[0-9a-f]+$/i.test(tx.raw_data_hex)) throw new Error('Нет raw_data_hex');
  if (!Array.isArray(tx.signature) || tx.signature.length !== 1) throw new Error('Ожидается одна подпись');
  const txID = createHash('sha256').update(Buffer.from(tx.raw_data_hex, 'hex')).digest('hex');
  if (txID !== String(tx.txID).toLowerCase()) throw new Error('txID не совпадает с raw_data_hex');

  const raw = utils.deserializeTx.deserializeTransaction('TriggerSmartContract', tx.raw_data_hex) as {
    contract: Array<{ type: string; parameter: { value: Record<string, unknown> } }>;
    expiration: number;
  };
  if (raw.contract.length !== 1 || raw.contract[0]!.type !== 'TriggerSmartContract') throw new Error('Это не вызов контракта');
  const v = raw.contract[0]!.parameter.value as {
    owner_address: string; contract_address: string; data: string; call_value?: number; call_token_value?: number;
  };
  if (v.owner_address.toLowerCase() !== toHex41(wallet)) throw new Error('Отправитель не наш адрес');
  if (v.contract_address.toLowerCase() !== toHex41(usdtContract)) throw new Error('Это не контракт USDT');
  if (v.call_value || v.call_token_value) throw new Error('Перевод не должен отправлять TRX');
  const t = decodeTransfer(v.data);
  if (!t) throw new Error('Это не transfer(address,uint256)');
  if (t.amount <= 0n) throw new Error('Сумма должна быть больше нуля');
  if (raw.expiration <= now) throw new Error('Транзакция просрочена');

  // в JSON-части не должно быть ничего иного, чем в подписанных байтах
  const jsonContract = (tx.raw_data as { contract?: Array<{ parameter?: { value?: { data?: string } } }> }).contract?.[0];
  if (jsonContract?.parameter?.value?.data && jsonContract.parameter.value.data.toLowerCase() !== v.data.toLowerCase()) {
    throw new Error('raw_data не совпадает с raw_data_hex');
  }

  const signer = Trx.ecRecover(tx as never);
  if (signer !== wallet) throw new Error('Подпись не от нашего адреса');
  return { txID, to: t.to, amount: t.amount, expiration: raw.expiration };
}

export interface VerifiedTrxTransfer {
  txID: string;
  to: string;
  amountSun: bigint;
  expiration: number;
}

/**
 * Проверяет подписанный в Mini App перевод TRX: это простой TransferContract с нашего адреса,
 * подпись наша, txID совпадает с подписанными байтами. Источник истины — raw_data_hex.
 */
export function verifySignedTrxTransfer(tx: SignedTx, wallet: string, now = Date.now()): VerifiedTrxTransfer {
  if (!tx || typeof tx.raw_data_hex !== 'string' || !/^[0-9a-f]+$/i.test(tx.raw_data_hex)) throw new Error('Нет raw_data_hex');
  if (!Array.isArray(tx.signature) || tx.signature.length !== 1) throw new Error('Ожидается одна подпись');
  const txID = createHash('sha256').update(Buffer.from(tx.raw_data_hex, 'hex')).digest('hex');
  if (txID !== String(tx.txID).toLowerCase()) throw new Error('txID не совпадает с raw_data_hex');

  let raw: { contract: Array<{ type: string; parameter: { value: Record<string, unknown> } }>; expiration: number };
  try {
    raw = utils.deserializeTx.deserializeTransaction('TransferContract', tx.raw_data_hex) as typeof raw;
  } catch {
    throw new Error('Это не перевод TRX');
  }
  if (raw.contract.length !== 1 || raw.contract[0]!.type !== 'TransferContract') throw new Error('Это не перевод TRX');
  const v = raw.contract[0]!.parameter.value as { owner_address?: string; to_address?: string; amount?: number | string };
  if (String(v.owner_address).toLowerCase() !== toHex41(wallet)) throw new Error('Отправитель не наш адрес');
  const toHex = String(v.to_address).toLowerCase();
  if (!/^41[0-9a-f]{40}$/.test(toHex)) throw new Error('Неверный адрес получателя');
  if (toHex === toHex41(wallet)) throw new Error('Это ваш собственный адрес');
  const amountSun = BigInt(v.amount ?? 0);
  if (amountSun <= 0n) throw new Error('Сумма должна быть больше нуля');
  if (raw.expiration <= now) throw new Error('Транзакция просрочена');

  const signer = Trx.ecRecover(tx as never);
  if (signer !== wallet) throw new Error('Подпись не от нашего адреса');
  return { txID, to: fromHex41(toHex), amountSun, expiration: raw.expiration };
}

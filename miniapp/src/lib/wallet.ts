import { generateMnemonic, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { TronWeb } from 'tronweb';

export const TRON_PATH = "m/44'/195'/0'/0/0"; // как в TronLink и Trust Wallet

/**
 * Путь адреса номер index из той же сид-фразы. Номер 0 — первый адрес (TRON_PATH).
 * Плановая смена кошелька берёт следующий номер: резервная копия (сид-фраза) не меняется.
 */
export function tronPath(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index > 0x7fffffff) throw new Error('Неверный номер адреса');
  return `m/44'/195'/0'/0/${index}`;
}

export function newMnemonic(words: 12 | 24 = 12): string {
  return generateMnemonic(wordlist, words === 12 ? 128 : 256);
}

export function normalizeMnemonic(m: string): string {
  return m.trim().toLowerCase().split(/\s+/).join(' ');
}

export function isValidMnemonic(m: string): boolean {
  return validateMnemonic(normalizeMnemonic(m), wordlist);
}

export interface Account { address: string; privateKey: string }

export function deriveAccount(mnemonic: string, index = 0): Account {
  const m = normalizeMnemonic(mnemonic);
  if (!isValidMnemonic(m)) throw new Error('Неверная сид-фраза');
  const a = TronWeb.fromMnemonic(m, tronPath(index)) as { address: string; privateKey: string };
  return { address: a.address, privateKey: a.privateKey.replace(/^0x/, '') };
}

/** 3 случайные позиции (1-based) для проверки записанной фразы */
export function pickCheckPositions(count: number, n = 3): number[] {
  const set = new Set<number>();
  const rnd = new Uint32Array(1);
  while (set.size < n) {
    crypto.getRandomValues(rnd);
    set.add((rnd[0]! % count) + 1);
  }
  return [...set].sort((a, b) => a - b);
}

export function isTronAddress(a: string): boolean {
  return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a) && TronWeb.isAddress(a);
}

export interface RefBlock { ref_block_bytes: string; ref_block_hash: string; expiration: number; timestamp: number }

export interface SignedTx {
  txID: string;
  raw_data_hex: string;
  raw_data: Record<string, unknown>;
  signature: string[];
  visible?: boolean;
}

// TronWeb без сети: всё собирается и подписывается локально.
const offline = new TronWeb({ fullHost: 'http://127.0.0.1:1' });

/**
 * Собрать и подписать transfer USDT полностью на телефоне.
 * С сервера берутся только параметры блока (ref block) — подменить получателя или сумму сервер не может.
 */
export async function buildSignedTransfer(p: {
  privateKey: string;
  from: string;
  to: string;
  amountRaw: bigint;
  usdtContract: string;
  feeLimitSun: number;
  refBlock: RefBlock;
}): Promise<SignedTx> {
  const blockHeader = { ...p.refBlock, timestamp: Date.now(), expiration: Date.now() + 60_000 };
  const { transaction } = await offline.transactionBuilder.triggerSmartContract(
    p.usdtContract,
    'transfer(address,uint256)',
    { feeLimit: p.feeLimitSun, callValue: 0, txLocal: true, blockHeader } as never,
    [
      { type: 'address', value: p.to },
      { type: 'uint256', value: p.amountRaw.toString() },
    ],
    p.from,
  );
  const signed = (await offline.trx.sign(transaction, p.privateKey)) as unknown as SignedTx;
  return signed;
}

/** Собрать и подписать простой перевод TRX полностью на телефоне. */
export async function buildSignedTrxTransfer(p: {
  privateKey: string;
  from: string;
  to: string;
  amountSun: bigint;
  refBlock: RefBlock;
}): Promise<SignedTx> {
  if (p.amountSun <= 0n || p.amountSun > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Неверная сумма');
  const blockHeader = { ...p.refBlock, timestamp: Date.now(), expiration: Date.now() + 60_000 };
  const tx = await offline.transactionBuilder.sendTrx(p.to, Number(p.amountSun), p.from, { blockHeader } as never);
  return (await offline.trx.sign(tx, p.privateKey)) as unknown as SignedTx;
}

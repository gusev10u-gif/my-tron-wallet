import { scrypt } from '@noble/hashes/scrypt.js';

/**
 * Шифрование сид-фразы PIN-кодом: ключ = scrypt(PIN, соль), шифр = AES-256-GCM (WebCrypto).
 * В открытом виде сид существует только в памяти на время подписи.
 */
export interface EncryptedBlob {
  v: 1;
  kdf: 'scrypt';
  N: number;
  r: number;
  p: number;
  salt: string; // base64
  iv: string;   // base64
  ct: string;   // base64
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const DEFAULT_KDF = { N: 2 ** 15, r: 8, p: 1 };

async function deriveKey(pin: string, salt: Uint8Array, kdf: { N: number; r: number; p: number }) {
  const raw = scrypt(enc.encode(pin), salt, { ...kdf, dkLen: 32 });
  return crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(secret: string, pin: string, kdf = DEFAULT_KDF): Promise<EncryptedBlob> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pin, salt, kdf);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(secret)));
  return { v: 1, kdf: 'scrypt', ...kdf, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}

export class WrongPinError extends Error {
  constructor() { super('Неверный PIN'); }
}

export async function decryptSecret(blob: EncryptedBlob, pin: string): Promise<string> {
  const key = await deriveKey(pin, unb64(blob.salt), blob);
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(blob.iv) as BufferSource }, key, unb64(blob.ct) as BufferSource);
    return dec.decode(pt);
  } catch {
    throw new WrongPinError();
  }
}

export function isValidPin(pin: string) {
  return /^\d{6}$/.test(pin);
}

/** Задержка после неверных PIN: 5 попыток без задержки, дальше 30 с, 1 мин, 2 мин… до 1 часа. */
export function lockoutMs(failures: number): number {
  if (failures < 5) return 0;
  return Math.min(30_000 * 2 ** (failures - 5), 3_600_000);
}

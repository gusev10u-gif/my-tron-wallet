import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decryptSecret, encryptSecret, WrongPinError } from '../src/lib/crypto';
import { reencryptSeed } from '../src/lib/change-pin';
import { loadSeedBlob, saveSeedBlob, type KeyStore } from '../src/lib/storage';
import { addrGroups, fmt, fmtInput, parseUsdt, plural, typeAmount } from '../src/lib/money';

const KDF = { N: 2 ** 10, r: 8, p: 1 };
const SEED = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('смена PIN', () => {
  let m: Map<string, string>;
  let store: KeyStore;
  beforeEach(() => {
    m = new Map();
    store = { kind: 'secure', get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v), remove: async (k) => void m.delete(k) };
  });
  const setup = async () => { const b = await encryptSecret(SEED, '111222', KDF); await saveSeedBlob(store, b, 'mainnet'); return b; };

  it('re-encrypts the same seed: only the new PIN opens it, no copy with the old PIN is left', async () => {
    const old = await setup();
    await reencryptSeed(store, 'mainnet', old, SEED, '333444', KDF);
    const now = (await loadSeedBlob(store, 'mainnet'))!;
    expect(await decryptSecret(now, '333444')).toBe(SEED);
    await expect(decryptSecret(now, '111222')).rejects.toBeInstanceOf(WrongPinError);
    expect([...m.keys()]).toEqual(['seed_mainnet_v1']);
  });
  it('keeps the old key when the storage fails to write the new one', async () => {
    const old = await setup();
    let writes = 0;
    const set = store.set;
    store.set = vi.fn(async (k, v) => { if (k === 'seed_mainnet_v1' && writes++ === 0) { m.delete(k); throw new Error('disk'); } return set(k, v); });
    await expect(reencryptSeed(store, 'mainnet', old, SEED, '333444', KDF)).rejects.toThrow('disk');
    expect(await decryptSecret((await loadSeedBlob(store, 'mainnet'))!, '111222')).toBe(SEED);
  });
  it('still opens with the old PIN if the app died between the two writes', async () => {
    const old = await setup();
    m.set('seed_mainnet_v1_prev', JSON.stringify(old));
    m.delete('seed_mainnet_v1');
    expect(await decryptSecret((await loadSeedBlob(store, 'mainnet'))!, '111222')).toBe(SEED);
  });
  it('rejects a malformed PIN', async () => {
    await expect(reencryptSeed(store, 'mainnet', await setup(), SEED, '12345', KDF)).rejects.toThrow('6 цифр');
  });
});

describe('суммы', () => {
  it('formats with a comma and round-trips through parseUsdt', () => {
    expect(fmt(12_840_500_000n)).toBe('12\u00a0840,5');
    expect(parseUsdt(fmt(12_840_500_001n))).toBe(12_840_500_001n);
    expect(parseUsdt('12000')).toBe(12_000_000_000n);
    expect(fmtInput('12000,50')).toBe('12\u00a0000,50');
    expect(fmtInput('')).toBe('0');
  });
  it('types an amount key by key', () => {
    const type = (s: string) => [...s].reduce((a, k) => typeAmount(a, k), '');
    expect(type('12000')).toBe('12000');
    expect(type('007')).toBe('7');
    expect(type(',5')).toBe('0,5');
    expect(type('1,,2')).toBe('1,2');
    expect(type('1,1234567')).toBe('1,123456');
    expect(typeAmount('1,', 'back')).toBe('1');
  });
  it('splits an address into groups of four and declines words', () => {
    expect(addrGroups('TPkpJvSTQZJdSdAnyzzxiKNR1aMjA96Ldv')).toEqual(['TPkp', 'JvST', 'QZJd', 'SdAn', 'yzzx', 'iKNR', '1aMj', 'A96L', 'dv']);
    expect([1, 2, 5, 11, 12, 21, 41, 112].map((n) => plural(n, 'а', 'б', 'в'))).toEqual(['а', 'б', 'в', 'в', 'в', 'а', 'а', 'в']);
  });
});

import { describe, expect, it } from 'vitest';
import { HDNodeWallet, Mnemonic } from 'ethers';
import { TronWeb } from 'tronweb';
import { buildSignedTransfer, deriveAccount, isValidMnemonic, newMnemonic, pickCheckPositions, TRON_PATH, tronPath } from '../src/lib/wallet';
import { decryptSecret, encryptSecret, lockoutMs, WrongPinError } from '../src/lib/crypto';
import { fmt, parseUsdt } from '../src/lib/money';

const FAST_KDF = { N: 2 ** 10, r: 8, p: 1 };

describe('wallet', () => {
  it('generates valid 12/24-word mnemonics', () => {
    expect(newMnemonic(12).split(' ')).toHaveLength(12);
    expect(newMnemonic(24).split(' ')).toHaveLength(24);
    expect(isValidMnemonic(newMnemonic())).toBe(true);
    expect(isValidMnemonic('abandon abandon abandon')).toBe(false);
  });

  it("derives the same address as an independent BIP44 implementation (m/44'/195'/0'/0/0)", () => {
    const m = newMnemonic();
    const a = deriveAccount(m);
    // независимая проверка: ethers HD → eth-адрес → TRON-адрес (0x41 + 20 байт)
    const node = HDNodeWallet.fromMnemonic(Mnemonic.fromPhrase(m), TRON_PATH);
    expect(a.privateKey).toBe(node.privateKey.slice(2));
    expect(a.address).toBe(TronWeb.address.fromHex('41' + node.address.slice(2)));
    expect(TronWeb.address.fromPrivateKey(a.privateKey)).toBe(a.address);
  });

  it('derives next addresses for planned rotation from the same seed (m/44\'/195\'/0\'/0/N)', () => {
    const m = newMnemonic();
    expect(tronPath(0)).toBe(TRON_PATH);
    expect(deriveAccount(m, 0)).toEqual(deriveAccount(m));
    const a2 = deriveAccount(m, 1);
    const node = HDNodeWallet.fromMnemonic(Mnemonic.fromPhrase(m), "m/44'/195'/0'/0/1");
    expect(a2.privateKey).toBe(node.privateKey.slice(2));
    expect(a2.address).not.toBe(deriveAccount(m).address);
    expect(() => tronPath(-1)).toThrow();
  });

  it('picks distinct check positions', () => {
    const p = pickCheckPositions(12);
    expect(new Set(p).size).toBe(3);
    expect(p.every((x) => x >= 1 && x <= 12)).toBe(true);
  });

  it('builds and signs a USDT transfer offline', async () => {
    const a = deriveAccount(newMnemonic());
    const tx = await buildSignedTransfer({
      privateKey: a.privateKey,
      from: a.address,
      to: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
      amountRaw: 1_500_000n,
      usdtContract: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf',
      feeLimitSun: 30_000_000,
      refBlock: { ref_block_bytes: 'abcd', ref_block_hash: '0123456789abcdef', expiration: 0, timestamp: 0 },
    });
    expect(tx.signature).toHaveLength(1);
    expect(tx.raw_data_hex).toMatch(/a9059cbb/);
  });
});

describe('pin encryption', () => {
  it('round-trips and rejects wrong PIN', async () => {
    const blob = await encryptSecret('secret words', '123456', FAST_KDF);
    expect(blob.ct).not.toContain('secret');
    expect(await decryptSecret(blob, '123456')).toBe('secret words');
    await expect(decryptSecret(blob, '654321')).rejects.toBeInstanceOf(WrongPinError);
  });
  it('lockout grows after 5 failures', () => {
    expect(lockoutMs(4)).toBe(0);
    expect(lockoutMs(5)).toBe(30_000);
    expect(lockoutMs(6)).toBe(60_000);
    expect(lockoutMs(50)).toBe(3_600_000);
  });
});

describe('money', () => {
  it('parses and formats', () => {
    expect(parseUsdt('1 000'.replace(' ', ''))).toBe(1_000_000_000n);
    expect(fmt(1_234_567_890n)).toBe('1\u00a0234,56789');
    expect(() => parseUsdt('1.1234567')).toThrow();
  });
});

describe('trx transfer', () => {
  it('builds and signs a plain TRX transfer offline', async () => {
    const { buildSignedTrxTransfer } = await import('../src/lib/wallet');
    const a = deriveAccount(newMnemonic());
    const tx = await buildSignedTrxTransfer({
      privateKey: a.privateKey, from: a.address, to: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', amountSun: 50_000_000n,
      refBlock: { ref_block_bytes: 'abcd', ref_block_hash: '0123456789abcdef', expiration: 0, timestamp: 0 },
    });
    expect(tx.signature).toHaveLength(1);
    expect((tx.raw_data as { contract: Array<{ type: string; parameter: { value: { amount: number } } }> }).contract[0]).toMatchObject({ type: 'TransferContract', parameter: { value: { amount: 50_000_000 } } });
    expect(tx.raw_data_hex).not.toMatch(/a9059cbb/);
    await expect(buildSignedTrxTransfer({ privateKey: a.privateKey, from: a.address, to: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', amountSun: 0n, refBlock: { ref_block_bytes: 'abcd', ref_block_hash: '0123456789abcdef', expiration: 0, timestamp: 0 } })).rejects.toThrow();
  });
});

import { describe, expect, it } from 'vitest';
import { TronWeb } from 'tronweb';
import { decodeTransfer, encodeTransfer, verifySignedTransfer, type SignedTx } from '../src/tron.js';

const USDT = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';
const TO = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';

// Полностью офлайн: TronWeb без сети, блок задаём вручную — так же будет делать Mini App.
const tw = new TronWeb({ fullHost: 'http://127.0.0.1:1' });
const blockHeader = { ref_block_bytes: 'abcd', ref_block_hash: '0123456789abcdef', expiration: Date.now() + 60_000, timestamp: Date.now() };

async function buildSigned(pk: string, from: string, to: string, amount: bigint, contract = USDT) {
  const { transaction } = await tw.transactionBuilder.triggerSmartContract(
    contract,
    'transfer(address,uint256)',
    { feeLimit: 30_000_000, txLocal: true, blockHeader } as never,
    [{ type: 'address', value: to }, { type: 'uint256', value: amount.toString() }],
    from,
  );
  return (await tw.trx.sign(transaction, pk)) as unknown as SignedTx;
}

describe('transfer encoding', () => {
  it('round-trips', () => {
    const d = encodeTransfer(TO, 1_234_567n);
    expect(decodeTransfer(d)).toEqual({ to: TO, amount: 1_234_567n });
    expect(decodeTransfer('deadbeef')).toBeNull();
  });
});

describe('verifySignedTransfer', () => {
  it('accepts a correct USDT transfer signed by the wallet', async () => {
    const acc = TronWeb.createRandom();
    const pk = acc.privateKey.replace(/^0x/, '');
    const tx = await buildSigned(pk, acc.address, TO, 5_000_000n);
    const v = verifySignedTransfer(tx, acc.address, USDT);
    expect(v.to).toBe(TO);
    expect(v.amount).toBe(5_000_000n);
    expect(v.txID).toBe(tx.txID);
  });

  it('rejects other signer, other contract, tampered hex, expired', async () => {
    const acc = TronWeb.createRandom();
    const other = TronWeb.createRandom();
    const pk = acc.privateKey.replace(/^0x/, '');
    const tx = await buildSigned(pk, acc.address, TO, 5_000_000n);

    expect(() => verifySignedTransfer(tx, other.address, USDT)).toThrow('Отправитель не наш адрес');

    const wrongContract = await buildSigned(pk, acc.address, TO, 5_000_000n, TO);
    expect(() => verifySignedTransfer(wrongContract, acc.address, USDT)).toThrow('Это не контракт USDT');

    const tampered = { ...tx, raw_data_hex: tx.raw_data_hex.replace(/.$/, (c) => (c === '0' ? '1' : '0')) };
    expect(() => verifySignedTransfer(tampered, acc.address, USDT)).toThrow();

    expect(() => verifySignedTransfer(tx, acc.address, USDT, blockHeader.expiration + 1)).toThrow('просрочена');

    // подпись чужим ключом от имени нашего адреса
    const forged = { ...tx, signature: (await tw.trx.sign({ ...tx, signature: [] } as never, other.privateKey.replace(/^0x/, ''), false, false).catch(() => null) as unknown as SignedTx | null)?.signature ?? ['00'.repeat(65)] };
    expect(() => verifySignedTransfer(forged, acc.address, USDT)).toThrow();
  });
});

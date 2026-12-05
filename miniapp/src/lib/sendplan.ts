/** Тестовый перевод перед основным: 11 USDT. */
export const TEST_AMOUNT_RAW = 11_000_000n;

export interface PlannedTransfer {
  kind: 'test' | 'rest' | 'single';
  amountRaw: bigint;
}

/**
 * Сумма больше тестовой: сначала тест 11 USDT, после подтверждения — остаток.
 * Сумма не больше тестовой: один перевод.
 */
export function planTransfers(amountRaw: bigint, testRaw = TEST_AMOUNT_RAW): PlannedTransfer[] {
  if (amountRaw <= 0n) throw new Error('Сумма должна быть больше нуля');
  if (amountRaw <= testRaw) return [{ kind: 'single', amountRaw }];
  return [
    { kind: 'test', amountRaw: testRaw },
    { kind: 'rest', amountRaw: amountRaw - testRaw },
  ];
}

export function tronscanLink(explorerTx: string, txId: string) {
  return explorerTx + txId;
}

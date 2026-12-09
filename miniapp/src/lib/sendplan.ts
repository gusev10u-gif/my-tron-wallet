/** Тестовый перевод перед основным: 11 USDT. */
export const TEST_AMOUNT_RAW = 11_000_000n;
/** До этой суммы включительно (10 000 USDT) перевод уходит одним платежом, без теста. */
export const NO_TEST_UP_TO_RAW = 10_000_000_000n;

export interface PlannedTransfer {
  kind: 'test' | 'rest' | 'single';
  amountRaw: bigint;
}

/**
 * До 10 000 USDT включительно — один перевод.
 * Больше: сначала тест 11 USDT, остаток — только после подтверждения кнопкой.
 */
export function planTransfers(amountRaw: bigint, testRaw = TEST_AMOUNT_RAW, noTestUpTo = NO_TEST_UP_TO_RAW): PlannedTransfer[] {
  if (amountRaw <= 0n) throw new Error('Сумма должна быть больше нуля');
  if (amountRaw <= noTestUpTo || amountRaw <= testRaw) return [{ kind: 'single', amountRaw }];
  return [
    { kind: 'test', amountRaw: testRaw },
    { kind: 'rest', amountRaw: amountRaw - testRaw },
  ];
}

export function tronscanLink(explorerTx: string, txId: string) {
  return explorerTx + txId;
}

import type { TronClient } from './tron.js';
import { SUN_PER_TRX } from './money.js';

/** Типичный расход энергии на transfer USDT: ~65k получателю с USDT, ~130k на пустой адрес. */
export const TYPICAL_TRANSFER_ENERGY = 65_000;
export const TRANSFER_BANDWIDTH_BYTES = 345;

export interface BalanceView {
  usdtRaw: string;
  trxSun: string;
  activated: boolean;
  energyPriceSun: number;
  typicalFeeSun: number;
  transfersLeft: number;
}

export function typicalFeeSun(energyPriceSun: number): number {
  return TYPICAL_TRANSFER_ENERGY * energyPriceSun + TRANSFER_BANDWIDTH_BYTES * 1000;
}

export async function getBalanceView(tron: TronClient, address: string, usdtContract: string): Promise<BalanceView> {
  const [acc, price] = await Promise.all([
    tron.getAccount(address, usdtContract),
    tron.getEnergyPriceSun().catch(() => 100),
  ]);
  const fee = typicalFeeSun(price);
  return {
    usdtRaw: acc.usdtRaw.toString(),
    trxSun: acc.trxSun.toString(),
    activated: acc.activated,
    energyPriceSun: price,
    typicalFeeSun: fee,
    transfersLeft: Number(acc.trxSun / BigInt(fee)),
  };
}

export { SUN_PER_TRX };

/**
 * Аренда энергии перед переводом USDT: дешевле, чем сжигать TRX.
 * Провайдер подключается через этот интерфейс и передаётся в buildApi.
 * Без провайдера Mini App показывает «аренда сейчас недоступна» и платит комиссию сжиганием TRX.
 */
export interface EnergyRenter {
  /** Цена аренды `energy` единиц энергии (sun) или null, если сейчас аренда недоступна. */
  quoteSun(energy: number): Promise<number | null>;
  /** Арендовать энергию на адрес. Возвращается, когда энергия уже начислена. */
  rent(address: string, energy: number): Promise<{ priceSun: number }>;
  /** Остаток предоплаченного баланса у провайдера (sun) или null, если узнать не удалось. */
  balanceSun?(): Promise<number | null>;
}

/** Ошибка аренды с текстом, который можно показать владельцу. */
export class EnergyError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
  }
}

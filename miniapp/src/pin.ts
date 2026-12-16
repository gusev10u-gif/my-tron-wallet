import { decryptSecret, lockoutMs, WrongPinError, type EncryptedBlob } from './lib/crypto';
import { getPinFailures, setPinFailures } from './lib/storage';
import { deriveAccount } from './lib/wallet';

export class LockedOutError extends Error {
  constructor(public waitMs: number) {
    super(`Слишком много попыток. Подождите ${Math.ceil(waitMs / 1000)} с.`);
  }
}

/** Расшифровать сид PIN-ом и вывести ключ адреса номер index (0 — первый адрес). */
export async function unlockWithPin(blob: EncryptedBlob, pin: string, index = 0) {
  return deriveAccount(await unlockSeed(blob, pin), index);
}

/** Расшифровать сид PIN-ом (с задержками после неверных попыток). Сид живёт только в памяти вызывающего. */
export async function unlockSeed(blob: EncryptedBlob, pin: string): Promise<string> {
  const f = getPinFailures();
  const wait = f.last + lockoutMs(f.count) - Date.now();
  if (wait > 0) throw new LockedOutError(wait);
  try {
    const seed = await decryptSecret(blob, pin);
    setPinFailures({ count: 0, last: 0 });
    return seed;
  } catch (e) {
    if (e instanceof WrongPinError) {
      const count = f.count + 1;
      setPinFailures({ count, last: Date.now() });
      const left = Math.max(0, 5 - count);
      throw new Error(left > 0 ? `Неверный PIN. Осталось попыток без задержки: ${left}` : `Неверный PIN. Следующая попытка через ${Math.ceil(lockoutMs(count) / 1000)} с.`);
    }
    throw e;
  }
}

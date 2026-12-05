import { decryptSecret, lockoutMs, WrongPinError, type EncryptedBlob } from './lib/crypto';
import { getPinFailures, setPinFailures } from './lib/storage';
import { deriveAccount } from './lib/wallet';

export class LockedOutError extends Error {
  constructor(public waitMs: number) {
    super(`Слишком много попыток. Подождите ${Math.ceil(waitMs / 1000)} с.`);
  }
}

export async function unlockWithPin(blob: EncryptedBlob, pin: string) {
  const f = getPinFailures();
  const wait = f.last + lockoutMs(f.count) - Date.now();
  if (wait > 0) throw new LockedOutError(wait);
  try {
    const seed = await decryptSecret(blob, pin);
    setPinFailures({ count: 0, last: 0 });
    return deriveAccount(seed);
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

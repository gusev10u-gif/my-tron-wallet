import { decryptSecret, DEFAULT_KDF, encryptSecret, isValidPin, type EncryptedBlob } from './crypto';
import { replaceSeedBlob, type KeyStore, type Network } from './storage';

/**
 * Перешифровать сид-фразу новым PIN-кодом. Прежняя запись в хранилище заменяется только после того,
 * как новая успешно расшифрована обратно; при сбое записи возвращается прежняя.
 */
export async function reencryptSeed(store: KeyStore, network: Network, blob: EncryptedBlob, seed: string, newPin: string, kdf = DEFAULT_KDF): Promise<EncryptedBlob> {
  if (!isValidPin(newPin)) throw new Error('PIN должен состоять из 6 цифр');
  const next = await encryptSecret(seed, newPin, kdf);
  if ((await decryptSecret(next, newPin)) !== seed) throw new Error('Проверка нового PIN не прошла, прежний PIN действует');
  await replaceSeedBlob(store, blob, next, network);
  return next;
}

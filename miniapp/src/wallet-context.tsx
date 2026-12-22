import { createContext, useContext } from 'react';
import type { State } from './lib/api';
import type { KeyStore } from './lib/storage';
import type { EncryptedBlob } from './lib/crypto';

export interface WalletCtx {
  state: State;
  store: KeyStore | null;
  blob: EncryptedBlob | null;
  /** адрес, выведенный из сида на этом телефоне */
  localAddress: string | null;
  canSign: boolean;
  /** Расшифровать сид PIN-ом и вернуть приватный ключ (с учётом задержек после неверных попыток) */
  unlock: (pin: string) => Promise<{ privateKey: string; address: string }>;
  /** Расшифровать сид один раз и вывести ключи адресов с этими номерами */
  unlockAccounts: (pin: string, indexes: number[]) => Promise<Array<{ privateKey: string; address: string }>>;
  /** Перешифровать сид новым PIN. Возвращает false, если Face ID после этого нужно включить заново. */
  changePin: (oldPin: string, newPin: string) => Promise<boolean>;
  /** Считать кошелёк активным: не блокировать, пока идёт отправка */
  keepAwake: () => void;
  reload: () => Promise<void>;
  lock: () => void;
}

export const Ctx = createContext<WalletCtx | null>(null);
export const useWallet = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error('no wallet ctx');
  return c;
};

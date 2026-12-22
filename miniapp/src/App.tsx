import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type State } from './lib/api';
import { getKeyStore, loadSeedBlob, type KeyStore } from './lib/storage';
import type { EncryptedBlob } from './lib/crypto';
import { insideTelegram, tg } from './lib/telegram';
import { Ctx, type WalletCtx } from './wallet-context';
import { unlockSeed, unlockWithPin } from './pin';
import { deriveAccount } from './lib/wallet';
import { Banner, PinPad, confirmMsg, useRoute } from './ui';
import { Icon } from './icons';
import { getAutoLockMin } from './lib/autolock';
import { reencryptSeed } from './lib/change-pin';
import { useAutoTheme } from './lib/theme';
import { bioAsked, bioAvailable, bioEnabled, bioLabel, disableBio, enableBio, pinByBio, setBioAsked } from './lib/biometric';
import { Onboarding } from './screens/Onboarding';
import { Home } from './screens/Home';
import { Receive } from './screens/Receive';
import { Send } from './screens/Send';
import { SendTrx } from './screens/SendTrx';
import { History } from './screens/History';
import { Comments } from './screens/Comments';
import { Contacts } from './screens/Contacts';
import { Wallets } from './screens/Wallets';
import { Settings } from './screens/Settings';

export function App() {
  const [state, setState] = useState<State | null>(null);
  const [store, setStore] = useState<KeyStore | null | undefined>(undefined);
  const [blob, setBlob] = useState<EncryptedBlob | null>(null);
  const [error, setError] = useState('');
  const [locked, setLocked] = useState(true);
  const [pinErr, setPinErr] = useState('');
  const [busy, setBusy] = useState(false);
  const lastActivity = useRef(Date.now());
  const [bio, setBio] = useState(false);
  const bioPrompted = useRef(false);
  const route = useRoute();
  useAutoTheme();

  const reload = useCallback(async () => {
    try {
      const [s, ks] = await Promise.all([api.state(), getKeyStore()]);
      setState(s);
      setStore(ks);
      setBlob(ks ? await loadSeedBlob(ks, s.network) : null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    tg?.ready();
    tg?.expand();
    tg?.disableVerticalSwipes?.();
    void reload();
  }, [reload]);

  // автоблокировка после бездействия, срок выбирается в настройках
  useEffect(() => {
    const touch = () => { lastActivity.current = Date.now(); };
    window.addEventListener('pointerdown', touch);
    window.addEventListener('keydown', touch);
    const t = setInterval(() => { if (Date.now() - lastActivity.current > getAutoLockMin() * 60_000) setLocked(true); }, 5_000);
    return () => { clearInterval(t); window.removeEventListener('pointerdown', touch); window.removeEventListener('keydown', touch); };
  }, []);

  if (!insideTelegram() && !import.meta.env.DEV) {
    return <div className="status"><Icon name="lock" size={54} width={1.4} /><p>Откройте кошелёк из Telegram-бота.</p></div>;
  }
  if (error) return <div><Banner kind="danger">Не удалось подключиться к серверу: {error}</Banner><button onClick={() => { setError(''); void reload(); }}>Повторить</button></div>;
  if (!state || store === undefined) return <div className="status"><p className="hint">Загрузка…</p></div>;

  // Нет ключа на этом устройстве, но есть защищённое хранилище — создаём кошелёк.
  if (store && !blob) {
    return <Onboarding store={store} network={state.network} serverAddress={state.address} walletIndex={state.walletIndex ?? 0} onDone={async () => { await reload(); setLocked(false); location.hash = '#/'; }} />;
  }

  const unlock: WalletCtx['unlock'] = async (pin) => {
    if (!blob) throw new Error('Ключа на этом устройстве нет');
    const acc = await unlockWithPin(blob, pin, state.walletIndex ?? 0);
    lastActivity.current = Date.now();
    return acc;
  };
  /** Ключи нескольких адресов из той же сид-фразы за один ввод PIN: для переноса со старого адреса на новый. */
  const unlockAccounts: WalletCtx['unlockAccounts'] = async (pin, indexes) => {
    if (!blob) throw new Error('Ключа на этом устройстве нет');
    const seed = await unlockSeed(blob, pin);
    lastActivity.current = Date.now();
    return indexes.map((i) => deriveAccount(seed, i));
  };

  const changePin: WalletCtx['changePin'] = async (oldPin, newPin) => {
    if (!blob || !store) throw new Error('Ключа на этом устройстве нет');
    const seed = await unlockSeed(blob, oldPin);
    setBlob(await reencryptSeed(store, state.network, blob, seed, newPin));
    lastActivity.current = Date.now();
    // Биометрия хранит PIN: без обновления она подставляла бы прежний.
    if (!(await bioEnabled())) return true;
    if (await enableBio(newPin)) return true;
    await disableBio();
    return false;
  };

  // Есть ключ — сначала PIN (или Face ID / отпечаток, если включены).
  if (blob && locked) {
    const doUnlock = async (pin: string, viaBio = false) => {
      setBusy(true);
      try {
        const acc = await unlock(pin);
        if (localStorage.getItem('address') !== acc.address) localStorage.setItem('address', acc.address);
        setPinErr('');
        setLocked(false);
        if (!viaBio && !bioAsked() && (await bioAvailable()) && !(await bioEnabled())) {
          setBioAsked();
          if (await confirmMsg(`Входить и подписывать переводы по ${bioLabel()} вместо PIN? Отключить можно в разделе «Настройки».`)) await enableBio(pin);
        }
      } catch (e) {
        setPinErr((e as Error).message);
        tg?.HapticFeedback?.notificationOccurred('error');
      } finally {
        setBusy(false);
      }
    };
    const tryBio = async () => {
      const pin = await pinByBio('Вход в кошелёк');
      if (pin) await doUnlock(pin, true);
    };
    return <BioLock bio={bio} setBio={setBio} prompted={bioPrompted} tryBio={tryBio}><PinPad title="Введите PIN" error={pinErr} busy={busy} onDone={(p) => doUnlock(p)} onBiometric={bio ? tryBio : undefined} bioLabel={bioLabel()} /></BioLock>;
  }

  if (!blob && !state.address) {
    return <div><h1>Кошелёк</h1><Banner kind="warn">На этом устройстве нет защищённого хранилища, а адрес ещё не создан. Откройте кошелёк в Telegram на телефоне (iPhone или Android).</Banner></div>;
  }

  const ctx: WalletCtx = {
    state,
    store,
    blob,
    localAddress: blob ? localStorage.getItem('address') : null,
    canSign: !!store && !!blob,
    unlock,
    unlockAccounts,
    changePin,
    keepAwake: () => { lastActivity.current = Date.now(); },
    reload,
    lock: () => setLocked(true),
  };

  const screen = route === 'receive' ? <Receive /> : route === 'send' && ctx.canSign ? <Send /> : route === 'send-trx' && ctx.canSign ? <SendTrx /> : route === 'history' ? <History /> : route === 'comments' ? <Comments /> : route === 'contacts' ? <Contacts /> : route === 'wallets' ? <Wallets /> : route === 'settings' ? <Settings /> : <Home />;
  return <Ctx.Provider value={ctx}>{screen}</Ctx.Provider>;
}

/** Проверяет, включена ли биометрия, и один раз сам предлагает войти по ней. */
function BioLock({ bio, setBio, prompted, tryBio, children }: { bio: boolean; setBio: (v: boolean) => void; prompted: { current: boolean }; tryBio: () => Promise<void>; children: ReactNode }) {
  useEffect(() => {
    void bioEnabled().then((on) => {
      setBio(on);
      if (on && !prompted.current) { prompted.current = true; void tryBio(); }
    });
  }, []);
  void bio;
  return <>{children}</>;
}

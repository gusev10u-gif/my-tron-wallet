import { useEffect, useState } from 'react';
import { api, type Balance, type FeeMode, type WalletsView } from '../lib/api';
import { fmt, plural } from '../lib/money';
import { Banner, Option, PinPad, Row, Sheet, TabBar, Top, alertMsg, navigate } from '../ui';
import { bioAvailable, bioEnabled, bioLabel, disableBio, enableBio } from '../lib/biometric';
import { AUTO_LOCK_OPTIONS, getAutoLockMin, setAutoLockMin } from '../lib/autolock';
import { getThemeMode, setThemeMode, THEME_LABEL, type ThemeMode } from '../lib/theme';
import { useWallet } from '../wallet-context';
import { haptic } from '../lib/telegram';
import { ExportSheet } from './Export';

const minutes = (n: number) => `${n} ${plural(n, 'минута', 'минуты', 'минут')}`;
const FEE_LABEL: Record<FeeMode, string> = { rent: 'аренда энергии', burn: 'сжигание TRX' };

export function Settings() {
  const w = useWallet();
  const [view, setView] = useState<'' | 'pin' | 'bio'>('');
  const [sheet, setSheet] = useState<'' | 'lock' | 'fee' | 'theme' | 'export'>('');
  const [bioAvail, setBioAvail] = useState(false);
  const [bioOn, setBioOn] = useState(false);
  const [pinErr, setPinErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [lockMin, setLockMin] = useState(getAutoLockMin);
  const [theme, setTheme] = useState<ThemeMode>(getThemeMode);
  const [fee, setFee] = useState<FeeMode | null>(null);
  const [bal, setBal] = useState<Balance | null>(null);
  const [wallets, setWallets] = useState<WalletsView | null>(null);
  useEffect(() => {
    void bioAvailable().then(setBioAvail);
    void bioEnabled().then(setBioOn);
    api.settings().then((s) => setFee(s.feeMode)).catch(() => undefined);
    api.balance().then(setBal).catch(() => undefined);
    api.wallets().then(setWallets).catch(() => undefined);
  }, []);

  if (view === 'pin') return <ChangePin onClose={() => setView('')} />;
  if (view === 'bio')
    return (
      <PinPad title="Введите PIN" hint={`Чтобы входить и подписывать по ${bioLabel()}`} error={pinErr} busy={busy} onCancel={() => { setPinErr(''); setView(''); }} onDone={async (pin) => {
        setBusy(true);
        try {
          await w.unlock(pin);
          const ok = await enableBio(pin);
          setBioOn(ok);
          setPinErr('');
          setView('');
          if (ok) haptic('success');
          else alertMsg('Telegram не разрешил доступ к биометрии. Его можно включить в настройках бота в Telegram.');
        } catch (e) {
          setPinErr((e as Error).message);
        } finally {
          setBusy(false);
        }
      }} />
    );

  const lowTrx = !!bal && Number(bal.trxSun) / 1e6 < w.state.trxLowThreshold;
  const rent = fee !== 'burn' && bal?.rentFeeSun != null;
  const left = bal ? (rent ? bal.transfersLeftRent ?? 0 : bal.transfersLeft) : 0;
  const backup = w.state.backupHourUtc;
  return (
    <>
      <div>
        <Top title="Настройки" back={null} />
        {w.canSign && (
          <>
            <h2>Защита</h2>
            <div className="group">
              {bioAvail && (
                <div className="set">
                  <span className="grow">Вход и подпись по {bioLabel()}</span>
                  <button className="switch" role="switch" aria-checked={bioOn} aria-label={`Вход и подпись по ${bioLabel()}`} onClick={async () => { if (bioOn) { await disableBio(); setBioOn(false); } else setView('bio'); }} />
                </div>
              )}
              <Row title="Сменить PIN" onClick={() => setView('pin')} />
              <Row title="Автоблокировка" value={minutes(lockMin)} onClick={() => setSheet('lock')} />
            </div>
          </>
        )}
        <h2>Адрес</h2>
        <div className="group">
          <Row title={`Текущий адрес №${(w.state.walletIndex ?? 0) + 1}`} value={wallets?.rotateDue ? 'пора сменить' : ''} accent={wallets?.rotateDue} onClick={() => navigate('wallets')} />
        </div>
        <h2>Комиссии</h2>
        <div className="group">
          <Row title="Способ" value={fee ? FEE_LABEL[fee] : ''} onClick={() => setSheet('fee')} />
          <Row title="Хватит на" value={bal ? `${left} ${plural(left, 'перевод', 'перевода', 'переводов')}` : '…'} />
          {bal?.rentBalanceSun != null && <Row title="Баланс CatFee" value={`${fmt(bal.rentBalanceSun)} TRX`} />}
          {w.canSign ? <Row title="Отправить TRX" value={bal ? `${fmt(bal.trxSun)} TRX` : ''} onClick={() => navigate('send-trx')} /> : <Row title="TRX на адресе" value={bal ? `${fmt(bal.trxSun)} TRX` : ''} />}
        </div>
        {bal && lowTrx && <Banner kind="danger">TRX мало. Пополните TRX на этот же адрес, иначе отправить USDT не получится.</Banner>}
        {bal?.rentBalanceSun != null && (bal.transfersLeftRent ?? 0) < 3 && <Banner kind="danger">Пополните баланс CatFee, иначе комиссия пойдёт сжиганием TRX и будет дороже.</Banner>}
        <h2>Данные и вид</h2>
        <div className="group">
          {backup !== undefined && <Row title="Копия базы в бот" value={backup === null ? 'выключена' : `ночью, в ${String(new Date(Date.UTC(2026, 0, 1, backup)).getHours()).padStart(2, '0')}:00`} />}
          <Row title="Выгрузка истории" value="Excel, CSV" onClick={() => setSheet('export')} />
          <Row title="Тема" value={THEME_LABEL[theme]} onClick={() => setSheet('theme')} />
        </div>
        {sheet === 'lock' && (
          <Sheet title="Автоблокировка" onClose={() => setSheet('')}>
            <p className="hint">Через сколько без касаний кошелёк снова спросит PIN.</p>
            {AUTO_LOCK_OPTIONS.map((n) => <Option key={n} title={minutes(n)} on={n === lockMin} onClick={() => { setAutoLockMin(n); setLockMin(n); setSheet(''); }} />)}
          </Sheet>
        )}
        {sheet === 'fee' && (
          <Sheet title="Комиссия за перевод USDT" onClose={() => setSheet('')}>
            {(['rent', 'burn'] as const).map((m) => (
              <Option key={m} on={fee === m} title={m === 'rent' ? 'Аренда энергии' : 'Сжигание TRX'}
                hint={m === 'rent' ? 'Дешевле, оплата с баланса CatFee' : 'Без посредников, TRX с вашего адреса'}
                value={!bal ? '' : m === 'rent' ? (bal.rentFeeSun != null ? `≈ ${fmt(bal.rentFeeSun)} TRX` : 'недоступна') : `≈ ${fmt(bal.typicalFeeSun)} TRX`}
                onClick={async () => { try { setFee((await api.saveSettings({ feeMode: m })).feeMode); setSheet(''); } catch (e) { alertMsg((e as Error).message); } }} />
            ))}
          </Sheet>
        )}
        {sheet === 'theme' && (
          <Sheet title="Тема" onClose={() => setSheet('')}>
            {(['auto', 'light', 'dark'] as const).map((m) => <Option key={m} title={m === 'auto' ? 'Как в Telegram' : m === 'light' ? 'Дневная' : 'Ночная'} on={theme === m} onClick={() => { setThemeMode(m); setTheme(m); setSheet(''); }} />)}
          </Sheet>
        )}
        {sheet === 'export' && <ExportSheet onClose={() => setSheet('')} />}
      </div>
      <TabBar on="settings" />
    </>
  );
}

/** Смена PIN: текущий, новый, повтор. Сид-фраза не меняется, она только шифруется заново. */
function ChangePin({ onClose }: { onClose: () => void }) {
  const w = useWallet();
  const [step, setStep] = useState<'old' | 'new' | 'repeat'>('old');
  const [oldPin, setOldPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const onOld = async (pin: string) => {
    setBusy(true);
    try {
      await w.unlock(pin);
      setOldPin(pin);
      setErr('');
      setStep('new');
    } catch (e) {
      setErr((e as Error).message);
      haptic('error');
    } finally {
      setBusy(false);
    }
  };
  const onNew = (pin: string) => {
    if (pin === oldPin) { setErr('Это ваш текущий PIN'); return; }
    if (/^(\d)\1{5}$/.test(pin) || '01234567890'.includes(pin) || '09876543210'.includes(pin)) { setErr('Слишком простой PIN'); return; }
    setNewPin(pin);
    setErr('');
    setStep('repeat');
  };
  const onRepeat = async (pin: string) => {
    if (pin !== newPin) { setErr('PIN не совпал, придумайте заново'); setStep('new'); haptic('error'); return; }
    setBusy(true);
    try {
      const bioOk = await w.changePin(oldPin, newPin);
      haptic('success');
      alertMsg(bioOk ? 'PIN изменён.' : `PIN изменён. Вход по ${bioLabel()} выключен, включите его заново.`);
      onClose();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  if (step === 'old') return <PinPad key="old" title="Текущий PIN" error={err} busy={busy} onDone={onOld} onCancel={onClose} />;
  if (step === 'new') return <PinPad key="new" title="Новый PIN" hint="6 цифр. Сид-фраза и её бумажная копия не меняются." error={err} onDone={onNew} onCancel={onClose} />;
  return <PinPad key="repeat" title="Повторите новый PIN" error={err} busy={busy} onDone={onRepeat} onCancel={onClose} />;
}

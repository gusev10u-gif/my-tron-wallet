import { useEffect, useRef, useState } from 'react';
import { api, type Contact, type TrxPrecheck } from '../lib/api';
import { findSimilar } from '../lib/poison';
import { fmt, parseUsdt } from '../lib/money';
import { buildSignedTrxTransfer, isTronAddress } from '../lib/wallet';
import { useWallet } from '../wallet-context';
import { Addr, Banner, PinPad, Top, copy, navigate } from '../ui';
import { haptic, tg } from '../lib/telegram';
import { bioEnabled, bioLabel, pinByBio } from '../lib/biometric';

type Step = 'form' | 'confirm' | 'pin' | 'run';
type RunState = 'sign' | 'sent' | 'confirmed' | 'failed';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** TRX, как и USDT, имеет 6 знаков после запятой */
const parseTrx = parseUsdt;

/**
 * Отправка TRX (например, пополнить баланс сервиса аренды энергии).
 * Перевод подписывается на телефоне; в историю USDT он не попадает.
 */
export function SendTrx() {
  const w = useWallet();
  const [step, setStep] = useState<Step>('form');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [trxSun, setTrxSun] = useState<bigint | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [pc, setPc] = useState<TrxPrecheck | null>(null);
  const [checked, setChecked] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [pinErr, setPinErr] = useState('');
  const [bio, setBio] = useState(false);
  const [run, setRun] = useState<{ state: RunState; txId?: string; error?: string }>({ state: 'sign' });
  const [copied, setCopied] = useState(false);
  /** Подписанный перевод уже ушёл в сеть: повторно подписывать нельзя, иначе TRX уйдут дважды */
  const sentRef = useRef<string | null>(null);

  useEffect(() => {
    api.balance().then((b) => setTrxSun(BigInt(b.trxSun))).catch(() => undefined);
    api.contacts().then(setContacts).catch(() => undefined);
    void bioEnabled().then(setBio);
  }, []);

  let amountSun: bigint | null = null;
  try { amountSun = amount ? parseTrx(amount) : null; } catch { amountSun = null; }
  const dest = to.trim();
  const toValid = isTronAddress(dest);
  const similar = toValid ? findSimilar(dest, contacts) : null;
  const explorer = (id: string) => w.state.explorerTx + id;

  const scan = () => {
    tg?.showScanQrPopup?.({ text: 'Наведите на QR-код адреса' }, (text) => {
      const m = text.match(/T[1-9A-HJ-NP-Za-km-z]{33}/);
      if (m) { setTo(m[0]); return true; }
      return false;
    });
  };
  const paste = async () => {
    try {
      const m = (await navigator.clipboard.readText()).match(/T[1-9A-HJ-NP-Za-km-z]{33}/);
      if (m) setTo(m[0]);
    } catch { /* нет доступа к буферу: вставьте вручную */ }
  };

  const review = async () => {
    setErr('');
    if (!toValid || !amountSun || amountSun <= 0n) return;
    setBusy(true);
    try {
      setPc(await api.trxPrecheck(dest, amountSun));
      setChecked(false);
      setStep('confirm');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const waitConfirm = async (txId: string) => {
    for (let n = 0; n < 60; n++) {
      await sleep(3000);
      const s = await api.trxStatus(txId).catch(() => null);
      if (s?.status === 'confirmed') { setRun({ state: 'confirmed', txId }); haptic('success'); window.dispatchEvent(new Event('wallet:refresh')); return; }
      if (s?.status === 'failed') { setRun({ state: 'failed', txId, error: s.failReason || 'Транзакция не прошла' }); haptic('error'); return; }
    }
    setRun({ state: 'failed', txId, error: 'Нет подтверждения 3 минуты. Проверьте в Tronscan, прежде чем отправлять снова.' });
  };

  const onPin = async (pin: string) => {
    if (!amountSun || sentRef.current) return;
    setBusy(true);
    setPinErr('');
    let key;
    try {
      key = await w.unlock(pin);
    } catch (e) {
      setPinErr((e as Error).message);
      haptic('error');
      setBusy(false);
      return;
    }
    setBusy(false);
    setRun({ state: 'sign' });
    setStep('run');
    try {
      const refBlock = await api.refBlock();
      const tx = await buildSignedTrxTransfer({ privateKey: key.privateKey, from: key.address, to: dest, amountSun, refBlock });
      const { txID } = await api.trxBroadcast(tx);
      sentRef.current = txID;
      setRun({ state: 'sent', txId: txID });
      await waitConfirm(txID);
    } catch (e) {
      setRun({ state: 'failed', error: (e as Error).message });
      haptic('error');
    }
  };

  if (step === 'pin')
    return (
      <div>
        <PinPad title="Введите PIN" hint={`Подписать перевод ${fmt(amountSun ?? 0n)} TRX`} error={pinErr} busy={busy} onDone={onPin}
          onBiometric={bio ? async () => { const p = await pinByBio('Подписать перевод TRX'); if (p) await onPin(p); } : undefined} bioLabel={bioLabel()} />
        <button className="link" onClick={() => setStep('confirm')}>Отмена</button>
      </div>
    );

  if (step === 'run') {
    const done = run.state === 'confirmed';
    const failed = run.state === 'failed';
    return (
      <div>
        <Top title={done ? 'Готово' : failed ? 'Не отправлено' : 'Отправка'} back={null} />
        <p><Addr a={dest} /></p>
        <div className="card">
          <div className="stage">
            <span className={`dot ${run.state}`} />
            <div style={{ flex: 1 }}>
              <div className="between"><b>Перевод TRX</b><b>{fmt(amountSun ?? 0n)} TRX</b></div>
              <div className="hint">{run.state === 'sign' ? 'подписываю…' : run.state === 'sent' ? 'отправлено, жду подтверждения…' : done ? 'подтверждено' : `ошибка: ${run.error}`}</div>
            </div>
          </div>
        </div>
        {failed && run.txId && <Banner kind="warn">Перевод ушёл в сеть, но подтверждения нет. Не отправляйте повторно, пока не проверите его в Tronscan.</Banner>}
        {run.txId && (
          <div className="row">
            <button className="secondary" onClick={() => tg?.openLink(explorer(run.txId!))}>Открыть в Tronscan</button>
            <button className="secondary" onClick={async () => { if (await copy(explorer(run.txId!))) { setCopied(true); setTimeout(() => setCopied(false), 1500); } }}>{copied ? 'Скопировано ✓' : 'Копировать ссылку'}</button>
          </div>
        )}
        {(done || failed) && <button onClick={() => navigate('')}>На главную</button>}
      </div>
    );
  }

  if (step === 'confirm' && pc && amountSun) {
    const left = BigInt(pc.trxSun) - amountSun - BigInt(pc.feeSun);
    const lowAfter = left >= 0n && Number(left) / 1e6 < w.state.trxLowThreshold;
    return (
      <div>
        <Top title="Проверьте перевод" back={null} />
        <div className="card">
          <div className="hint">Получатель{pc.contactName ? `: ${pc.contactName}` : ''}</div>
          <p><Addr a={dest} /></p>
          <div className="big">{fmt(amountSun)} TRX</div>
          <div className="between"><span className="hint">Комиссия сети</span><span>{pc.feeSun ? `≈ ${fmt(pc.feeSun)} TRX` : 'бесплатно'}</span></div>
          {left >= 0n && <div className="between"><span className="hint">Останется в кошельке</span><span>{fmt(left)} TRX</span></div>}
        </div>
        {pc.similarTo && <Banner kind="danger"><b>Адрес похож на {pc.similarTo.name ? `контакт «${pc.similarTo.name}»` : 'знакомый адрес'}, но это другой адрес.</b> Возможна подмена.</Banner>}
        {!pc.recipientActivated && <Banner kind="warn">На этот адрес ещё никто ничего не отправлял. Проверьте его ещё раз: первый перевод стоит на 1,1 TRX дороже.</Banner>}
        {!pc.enough && <Banner kind="danger">Не хватает TRX: на балансе {fmt(pc.trxSun)} TRX.</Banner>}
        {pc.enough && lowAfter && <Banner kind="warn">После перевода останется мало TRX на комиссии за переводы USDT.</Banner>}
        {!pc.trusted && (
          <Banner kind="warn">
            Перевод TRX нельзя отменить. Сверьте первые и последние символы адреса с источником.
            <label className="check"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> Адрес проверен</label>
          </Banner>
        )}
        <button disabled={!pc.enough || (!pc.trusted && !checked)} onClick={() => { setPinErr(''); setStep('pin'); }}>Подтвердить PIN-кодом</button>
        <button className="link" onClick={() => setStep('form')}>Изменить</button>
      </div>
    );
  }

  return (
    <div>
      <Top title="Отправить TRX" />
      {w.state.network === 'nile' && <Banner kind="info">Тестовая сеть Nile.</Banner>}
      <Banner kind="info">Здесь отправляется <b>TRX</b>, а не USDT. Например, чтобы пополнить баланс сервиса аренды энергии.</Banner>
      <div className="card">
        <div className="hint">Адрес получателя</div>
        <input value={to} placeholder="T…" autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => setTo(e.target.value)} />
        <div className="row" style={{ marginTop: 8 }}>
          <button className="secondary" onClick={paste}>Вставить</button>
          <button className="secondary" onClick={scan}>QR-код</button>
        </div>
        {dest && !toValid && <p className="err" style={{ marginTop: 8 }}>Это не адрес TRON.</p>}
        {toValid && <p style={{ marginTop: 8 }}><Addr a={dest} /></p>}
        {similar && <p className="err"><b>Похож на контакт «{similar.name}», но это другой адрес.</b> Возможна подмена.</p>}
      </div>
      <div className="card">
        <div className="between"><span className="hint">Сумма, TRX</span>{trxSun != null && <span className="hint">Доступно {fmt(trxSun)} TRX</span>}</div>
        <input value={amount} inputMode="decimal" placeholder="0" onChange={(e) => setAmount(e.target.value)} />
        {amount && amountSun == null && <p className="err" style={{ marginTop: 8 }}>Неверная сумма.</p>}
        {amountSun != null && trxSun != null && amountSun > trxSun && <p className="err" style={{ marginTop: 8 }}>Больше, чем есть на балансе.</p>}
      </div>
      {err && <Banner kind="danger">{err}</Banner>}
      <button disabled={busy || !toValid || !amountSun || amountSun <= 0n || (trxSun != null && amountSun > trxSun)} onClick={review}>Далее</button>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { api, type Contact, type Precheck } from '../lib/api';
import { fmt, parseUsdt } from '../lib/money';
import { buildSignedTransfer, isTronAddress } from '../lib/wallet';
import { useWallet } from '../wallet-context';
import { Addr, Banner, PinPad, Top, navigate } from '../ui';
import { haptic, tg } from '../lib/telegram';

type Step = 'form' | 'confirm' | 'pin' | 'sending' | 'sent' | 'error';

export function Send() {
  const w = useWallet();
  const [step, setStep] = useState<Step>('form');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [balanceRaw, setBalanceRaw] = useState<bigint | null>(null);
  const [pc, setPc] = useState<Precheck | null>(null);
  const [err, setErr] = useState('');
  const [pinErr, setPinErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [newAddrOk, setNewAddrOk] = useState(false);
  const [txId, setTxId] = useState('');
  const [status, setStatus] = useState<'pending' | 'confirmed' | 'failed'>('pending');
  const [failReason, setFailReason] = useState('');

  useEffect(() => {
    api.contacts().then(setContacts).catch(() => undefined);
    api.balance().then((b) => setBalanceRaw(BigInt(b.usdtRaw))).catch(() => undefined);
  }, []);

  let amountRaw: bigint | null = null;
  try { amountRaw = amount ? parseUsdt(amount) : null; } catch { amountRaw = null; }
  const toValid = isTronAddress(to.trim());
  const usdtContract = w.state.usdtContract;
  const isContractAddr = to.trim() === usdtContract;
  const limitRaw = BigInt(Math.round(w.state.transferLimitUsdt * 1e6));

  const scan = () => {
    tg?.showScanQrPopup?.({ text: 'Наведите на QR-код адреса' }, (text) => {
      const m = text.match(/T[1-9A-HJ-NP-Za-km-z]{33}/);
      if (m) { setTo(m[0]); return true; }
      return false;
    });
  };

  const review = async () => {
    setErr('');
    if (!toValid || !amountRaw || amountRaw <= 0n) return;
    if (isContractAddr) { setErr('Это адрес контракта USDT, а не кошелька. Перевод туда потеряется.'); return; }
    setBusy(true);
    try {
      const r = await api.precheck(to.trim(), amountRaw);
      setPc(r);
      setNewAddrOk(!r.newRecipient);
      setStep('confirm');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const signAndSend = async (pin: string) => {
    if (!pc || !amountRaw) return;
    setBusy(true);
    setPinErr('');
    let privateKey = '';
    let stage: 'unlock' | 'send' = 'unlock';
    try {
      const acc = await w.unlock(pin);
      stage = 'send';
      privateKey = acc.privateKey;
      const refBlock = await api.refBlock();
      const tx = await buildSignedTransfer({
        privateKey,
        from: acc.address,
        to: to.trim(),
        amountRaw,
        usdtContract,
        feeLimitSun: pc.feeLimitSun,
        refBlock,
      });
      privateKey = '';
      setStep('sending');
      const r = await api.broadcast(tx);
      setTxId(r.txID);
      setStep('sent');
      haptic('success');
    } catch (e) {
      privateKey = '';
      if (stage === 'unlock') {
        setPinErr((e as Error).message);
        haptic('error');
      } else {
        setErr((e as Error).message);
        setStep('error');
      }
    } finally {
      setBusy(false);
    }
  };

  // ждём подтверждения
  useEffect(() => {
    if (step !== 'sent' || !txId) return;
    let stop = false;
    const poll = async () => {
      for (let i = 0; i < 60 && !stop; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const list = await api.transactions({ q: txId, limit: 1 }).catch(() => []);
        const t = list[0];
        if (t && t.status !== 'pending') {
          setStatus(t.status);
          setFailReason(t.failReason ?? '');
          haptic(t.status === 'confirmed' ? 'success' : 'error');
          return;
        }
      }
    };
    void poll();
    return () => { stop = true; };
  }, [step, txId]);

  if (step === 'pin')
    return (
      <div>
        <Top title="" back={null} />
        <PinPad title="Введите PIN" hint={`Подписать перевод ${fmt(amountRaw ?? 0n)} USDT`} error={pinErr} busy={busy} onDone={signAndSend} />
        <button className="link" onClick={() => setStep('confirm')}>Отмена</button>
      </div>
    );

  if (step === 'sending') return <div className="status"><div className="icon">📡</div><p>Отправляю в сеть…</p></div>;

  if (step === 'sent')
    return (
      <div className="status">
        <div className="icon">{status === 'confirmed' ? '✅' : status === 'failed' ? '❌' : '⏳'}</div>
        <h1>{status === 'confirmed' ? 'Подтверждено' : status === 'failed' ? 'Ошибка' : 'Отправлено'}</h1>
        <p>{fmt(amountRaw ?? 0n)} USDT → <Addr a={to.trim()} /></p>
        {status === 'pending' && <p className="hint">Обычно подтверждение занимает меньше минуты.</p>}
        {status === 'failed' && <Banner kind="danger">{failReason || 'Транзакция не прошла'}</Banner>}
        <button className="secondary" onClick={() => tg?.openLink(w.state.explorerTx + txId)}>Открыть в Tronscan</button>
        <p />
        <button onClick={() => navigate('')}>На главную</button>
      </div>
    );

  if (step === 'error')
    return (
      <div className="status">
        <div className="icon">❌</div>
        <h1>Не отправлено</h1>
        <Banner kind="danger">{err}</Banner>
        <button onClick={() => setStep('confirm')}>Назад</button>
      </div>
    );

  if (step === 'confirm' && pc && amountRaw) {
    const trxAfter = BigInt(pc.trxSun) - BigInt(pc.feeSun);
    const needPinAgainForLimit = amountRaw > limitRaw;
    return (
      <div>
        <Top title="Подтверждение" back={null} />
        <div className="card">
          <div className="hint">Получатель{pc.contactName ? ` · ${pc.contactName}` : ''}</div>
          <p style={{ fontSize: 18 }}><Addr a={to.trim()} /></p>
          <div className="hint">Сумма</div>
          <div className="big">{fmt(amountRaw)} USDT</div>
          <div className="between" style={{ marginTop: 10 }}><span className="hint">Комиссия (примерно)</span><span>{fmt(pc.feeSun)} TRX</span></div>
          <div className="between"><span className="hint">TRX после перевода</span><span>{fmt(trxAfter > 0n ? trxAfter : 0n)} TRX</span></div>
        </div>
        {!pc.recipientActivated && <Banner kind="warn">У получателя ещё нет USDT — комиссия примерно вдвое выше.</Banner>}
        {!pc.enoughTrx && <Banner kind="danger">Не хватает TRX на комиссию. Пополните TRX на свой адрес.</Banner>}
        {!pc.enoughUsdt && <Banner kind="danger">Не хватает USDT.</Banner>}
        {needPinAgainForLimit && <Banner kind="warn">Сумма больше лимита {w.state.transferLimitUsdt} USDT — проверьте её ещё раз.</Banner>}
        {pc.newRecipient && (
          <Banner kind="warn">
            <b>Вы ещё не отправляли на этот адрес.</b> Сверьте первые и последние 6 символов с источником.
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', color: 'inherit' }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={newAddrOk} onChange={(e) => setNewAddrOk(e.target.checked)} />
              Адрес проверен
            </label>
          </Banner>
        )}
        <button disabled={!pc.enoughTrx || !pc.enoughUsdt || !newAddrOk} onClick={() => { setPinErr(''); setStep('pin'); }}>Подтвердить PIN-кодом</button>
        <button className="link" onClick={() => setStep('form')}>Изменить</button>
      </div>
    );
  }

  return (
    <div>
      <Top title="Отправить USDT" />
      {w.state.network === 'nile' && <Banner kind="info">🧪 Тестовая сеть Nile.</Banner>}
      <label>Адрес получателя (TRC20)</label>
      <div className="row" style={{ alignItems: 'stretch' }}>
        <input style={{ flex: 4 }} className="mono" placeholder="T…" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value.trim())} />
        {tg?.showScanQrPopup && <button className="secondary" style={{ flex: 1 }} onClick={scan}>QR</button>}
      </div>
      {to && !toValid && <p style={{ color: 'var(--danger)' }}>Неверный адрес TRON</p>}
      {toValid && <p className="hint"><Addr a={to} /></p>}
      {contacts.length > 0 && (
        <select value="" onChange={(e) => e.target.value && setTo(e.target.value)} style={{ marginTop: 6 }}>
          <option value="">Выбрать из контактов…</option>
          {contacts.map((c) => <option key={c.address} value={c.address}>{c.name} — {c.address.slice(0, 6)}…{c.address.slice(-6)}</option>)}
        </select>
      )}
      <label>Сумма, USDT</label>
      <div className="row">
        <input style={{ flex: 4 }} inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <button className="secondary" style={{ flex: 1 }} disabled={balanceRaw === null} onClick={() => balanceRaw !== null && setAmount(fmt(balanceRaw, 0).replace(/\s/g, ''))}>Всё</button>
      </div>
      {balanceRaw !== null && <p className="hint">Доступно: {fmt(balanceRaw)} USDT</p>}
      {amount && amountRaw === null && <p style={{ color: 'var(--danger)' }}>Неверная сумма (не больше 6 знаков после точки)</p>}
      {err && <Banner kind="danger">{err}</Banner>}
      <p />
      <button disabled={!toValid || !amountRaw || busy} onClick={review}>{busy ? 'Проверяю…' : 'Дальше'}</button>
    </div>
  );
}

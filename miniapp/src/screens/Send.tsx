import { useEffect, useRef, useState } from 'react';
import { api, type Balance, type Contact, type FeeMode, type Peer, type Precheck, type Suggestion } from '../lib/api';
import { findSimilar } from '../lib/poison';
import { PeerRow, useRecentPeers } from './People';
import { fmt, parseUsdt } from '../lib/money';
import { buildSignedTransfer, isTronAddress } from '../lib/wallet';
import { NO_TEST_UP_TO_RAW, planTransfers, tronscanLink, type PlannedTransfer } from '../lib/sendplan';
import { useWallet } from '../wallet-context';
import { Addr, Banner, PinPad, Top, confirmMsg, copy, hashQuery, navigate } from '../ui';
import { haptic, tg } from '../lib/telegram';
import { bioEnabled, bioLabel, pinByBio } from '../lib/biometric';
import { rub, useRubRate } from '../lib/rate';

type Step = 'form' | 'confirm' | 'pin' | 'run';
type StageState = 'wait' | 'rent' | 'sign' | 'sent' | 'confirmed' | 'failed';
interface Stage extends PlannedTransfer { state: StageState; txId?: string; error?: string }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Тест ушёл, остаток ждёт кнопки владельца. Хранится, чтобы не потерять после блокировки. */
const PENDING_KEY = 'pending_rest_v1';
interface PendingRest {
  to: string; amount: string; peer: Peer | null; feeMode?: FeeMode;
  source: { peerId: string; messageId: number; address: string } | null;
  stages: Array<Omit<Stage, 'amountRaw'> & { amountRaw: string }>;
}
export function loadPendingRest(): PendingRest | null {
  try { return JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null') as PendingRest | null; } catch { return null; }
}
const clearPendingRest = () => localStorage.removeItem(PENDING_KEY);

const STAGE_LABEL: Record<PlannedTransfer['kind'], string> = {
  test: 'Тестовый перевод',
  rest: 'Остаток',
  single: 'Перевод',
};
const STATE_LABEL: Record<StageState, string> = {
  wait: 'ожидает',
  rent: 'арендую энергию…',
  sign: 'подписываю…',
  sent: 'ждём подтверждения в сети…',
  confirmed: 'подтверждено',
  failed: 'ошибка',
};

export function Send() {
  const w = useWallet();
  const [step, setStep] = useState<Step>('form');
  const [to, setTo] = useState('');
  /** Сообщение в Telegram, откуда подставлен адрес (ссылка сохранится в истории) */
  const [source, setSource] = useState<{ peerId: string; messageId: number; address: string } | null>(null);
  const [amount, setAmount] = useState('');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [balanceRaw, setBalanceRaw] = useState<bigint | null>(null);
  const [bal, setBal] = useState<Balance | null>(null);
  const [feeMode, setFeeMode] = useState<FeeMode>('rent');
  const [bio, setBio] = useState(false);
  const rate = useRubRate();
  useEffect(() => { void bioEnabled().then(setBio); }, []);
  const [newName, setNewName] = useState('');
  const [contactSaved, setContactSaved] = useState(false);
  const [pc, setPc] = useState<Precheck | null>(null);
  const [err, setErr] = useState('');
  const [pinErr, setPinErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [newAddrOk, setNewAddrOk] = useState(false);
  const [stages, setStages] = useState<Stage[]>([]);
  /** Тест подтверждён в сети, ждём, пока владелец нажмёт «отправить остаток» */
  const [awaitOk, setAwaitOk] = useState(false);
  /** Сообщение «Проверь тест …» собеседнику после подтверждения теста */
  const [notice, setNotice] = useState<'' | 'sent' | string>('');
  const [note, setNote] = useState('');
  const [noteSaved, setNoteSaved] = useState(false);
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteErr, setNoteErr] = useState('');
  const saveNote = async () => {
    setNoteBusy(true);
    try {
      for (const s of stages) if (s.txId) await api.updateTx(s.txId, { note: note.trim() });
      setNoteSaved(true);
      setNoteErr('');
    } catch (e) {
      setNoteErr((e as Error).message);
    } finally {
      setNoteBusy(false);
    }
  };
  const [copied, setCopied] = useState<'auto' | 'manual' | 'no' | null>(null);
  /** Ссылка на перевод ушла собеседнику в Telegram: '' — не отправляли, 'sending', 'sent' или текст ошибки */
  const [linkSent, setLinkSent] = useState<string>('');
  const sendLink = (p: Peer, txId: string, testTxId?: string) => {
    setLinkSent('sending');
    api.tgSendTxLink(p.id, txId, testTxId).then(() => setLinkSent('sent')).catch((e) => setLinkSent((e as Error).message));
  };
  const keyRef = useRef<{ privateKey: string; address: string } | null>(null);
  const { peers } = useRecentPeers();
  const [peer, setPeer] = useState<Peer | null>(() => {
    const q = hashQuery();
    const id = q.get('peer');
    return id ? { id, name: q.get('name') ?? '', username: null } : null;
  });
  const [sugg, setSugg] = useState<Suggestion[] | null>(null);
  const [suggErr, setSuggErr] = useState('');

  useEffect(() => {
    if (!peer) { setSugg(null); return; }
    setSugg(null);
    setSuggErr('');
    // список последних нужен серверу, чтобы разрешить чтение этого чата
    api.tgRecent()
      .then(() => api.tgSuggest(peer.id))
      .then(setSugg)
      .catch((e) => setSuggErr((e as Error).message));
  }, [peer?.id]);

  const applySuggestion = async (s: Suggestion) => {
    const short = `${s.address.slice(0, 6)}…${s.address.slice(-6)}`;
    const msg = s.amount
      ? `Подставить адрес ${short} и сумму ${s.amount} USDT из переписки с ${peer?.name}?`
      : `Подставить адрес ${short} из переписки с ${peer?.name}? Сумму не нашёл, введите её сами.`;
    if (!(await confirmMsg(msg))) return;
    if (peer) setSource({ peerId: peer.id, messageId: s.messageId, address: s.address });
    setTo(s.address);
    if (s.amount) setAmount(s.amount);
  };

  // Возврат к остатку, который ждёт подтверждения (после блокировки или с главной).
  useEffect(() => {
    if (hashQuery().get('resume') !== '1') return;
    const p = loadPendingRest();
    if (!p) return;
    setTo(p.to); setAmount(p.amount); setPeer(p.peer); setSource(p.source); if (p.feeMode) setFeeMode(p.feeMode);
    const st = p.stages.map((s) => ({ ...s, amountRaw: BigInt(s.amountRaw) }));
    setStages(st);
    setStep('run');
    setAwaitOk(true);
    const rest = st.find((s) => s.state !== 'confirmed');
    if (rest) api.precheck(p.to, rest.amountRaw).then(setPc).catch((e) => setErr((e as Error).message));
  }, []);

  useEffect(() => {
    api.contacts().then(setContacts).catch(() => undefined);
    api.balance().then((b) => { setBal(b); setBalanceRaw(BigInt(b.usdtRaw)); }).catch(() => undefined);
    api.settings().then((s) => setFeeMode(s.feeMode)).catch(() => undefined);
    return () => { keyRef.current = null; };
  }, []);

  let amountRaw: bigint | null = null;
  try { amountRaw = amount ? parseUsdt(amount) : null; } catch { amountRaw = null; }
  const dest = to.trim();
  const toValid = isTronAddress(dest);
  const usdtContract = w.state.usdtContract;
  const plan = amountRaw && amountRaw > 0n ? planTransfers(amountRaw) : [];
  const similar = toValid ? findSimilar(dest, contacts) : null;
  const useRent = feeMode === 'rent' && pc?.rentFeeSun != null;
  const feePer = pc ? (useRent ? pc.rentFeeSun! : pc.feeSun) : 0;
  /** Галочка «Адрес проверен»: только для сумм больше 10 000 USDT и не для проверенных контактов ★ */
  const needCheck = !!pc && !!amountRaw && amountRaw > NO_TEST_UP_TO_RAW && !pc.trusted;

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
    if (dest === usdtContract) { setErr('Это адрес контракта USDT, а не кошелька. Перевод туда потеряется.'); return; }
    setBusy(true);
    try {
      const r = await api.precheck(dest, amountRaw);
      setPc(r);
      setNewAddrOk(false);
      setStep('confirm');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const update = (i: number, patch: Partial<Stage>) =>
    setStages((s) => s.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  /** Подписать и отправить один перевод, дождаться подтверждения. */
  const runOne = async (i: number, st: Stage): Promise<string> => {
    const key = keyRef.current;
    if (!key || !pc) throw new Error('Ключ не разблокирован');
    if (useRent) {
      update(i, { state: 'rent', error: undefined });
      await api.rentEnergy(pc.energy);
    }
    update(i, { state: 'sign', error: undefined });
    const refBlock = await api.refBlock();
    const tx = await buildSignedTransfer({
      privateKey: key.privateKey, from: key.address, to: dest, amountRaw: st.amountRaw,
      usdtContract, feeLimitSun: pc.feeLimitSun, refBlock,
    });
    const { txID } = await api.broadcast(tx, source && source.address === dest ? { peerId: source.peerId, messageId: source.messageId } : undefined);
    update(i, { state: 'sent', txId: txID });
    for (let n = 0; n < 60; n++) {
      await sleep(3000);
      const s = await api.txStatus(txID).catch(() => null);
      if (s?.status === 'confirmed') { update(i, { state: 'confirmed' }); return txID; }
      if (s?.status === 'failed') throw new Error(s.failReason || 'Транзакция не прошла');
    }
    throw new Error('Нет подтверждения 3 минуты. Проверьте в Tronscan, прежде чем повторять.');
  };

  /** Выполнить этапы, начиная с from (для повтора остатка). */
  const runFrom = async (list: Stage[], from: number) => {
    let lastTx = '';
    for (let i = from; i < list.length; i++) {
      try {
        lastTx = await runOne(i, list[i]!);
        if (list[i]!.kind === 'test' && i + 1 < list.length) {
          if (peer) {
            const p = peer;
            api.tgTestNotice(p.id, lastTx).then(() => setNotice('sent')).catch((e) => setNotice((e as Error).message));
          }
          // Остаток — только по кнопке владельца, не автоматически.
          const saved: PendingRest = {
            to: dest, amount, peer, source, feeMode,
            stages: list.map((s, j) => ({ ...s, amountRaw: s.amountRaw.toString(), ...(j === i ? { state: 'confirmed' as StageState, txId: lastTx } : {}) })),
          };
          localStorage.setItem(PENDING_KEY, JSON.stringify(saved));
          setAwaitOk(true);
          haptic('success');
          return;
        }
      } catch (e) {
        update(i, { state: 'failed', error: (e as Error).message });
        haptic('error');
        keyRef.current = null;
        return;
      }
    }
    keyRef.current = null;
    clearPendingRest();
    haptic('success');
    const link = tronscanLink(w.state.explorerTx, lastTx);
    if (peer) sendLink(peer, lastTx, list.find((s) => s.kind === 'test')?.txId);
    setCopied((await copy(link)) ? 'auto' : 'no');
  };

  const continueRest = async () => {
    const restIdx = stages.findIndex((s) => s.state !== 'confirmed');
    const rest = stages[restIdx];
    if (!rest) return;
    if (!(await confirmMsg(`Отправить остаток ${fmt(rest.amountRaw)} USDT на ${dest.slice(0, 6)}…${dest.slice(-6)}?`))) return;
    setAwaitOk(false);
    if (keyRef.current && pc) void runFrom(stages, restIdx);
    else { setPinErr(''); setStep('pin'); }
  };
  const cancelRest = async () => {
    if (!(await confirmMsg('Не отправлять остаток? Тестовый перевод уже у получателя.'))) return;
    keyRef.current = null;
    clearPendingRest();
    navigate('');
  };

  const onPin = async (pin: string) => {
    setBusy(true);
    setPinErr('');
    try {
      keyRef.current = await w.unlock(pin);
    } catch (e) {
      setPinErr((e as Error).message);
      haptic('error');
      setBusy(false);
      return;
    }
    setBusy(false);
    // повтор: продолжаем с первого незавершённого этапа
    const existing = stages.length ? stages : plan.map((p) => ({ ...p, state: 'wait' as StageState }));
    const from = Math.max(0, existing.findIndex((s) => s.state !== 'confirmed'));
    setStages(existing);
    setCopied(null);
    setStep('run');
    void runFrom(existing, from);
  };

  // ---------- экраны ----------

  if (step === 'pin')
    return (
      <div>
        <PinPad title="Введите PIN" hint={stages.length ? 'Повторить отправку остатка' : `Подписать ${plan.length === 2 ? '2 перевода' : 'перевод'} на ${fmt(amountRaw ?? 0n)} USDT`} error={pinErr} busy={busy} onDone={onPin}
          onBiometric={bio ? async () => { const p = await pinByBio('Подписать перевод'); if (p) await onPin(p); } : undefined} bioLabel={bioLabel()} />
        <button className="link" onClick={() => setStep(stages.length ? 'run' : 'confirm')}>Отмена</button>
      </div>
    );

  if (step === 'run') {
    const failed = stages.find((s) => s.state === 'failed');
    const done = stages.length > 0 && stages.every((s) => s.state === 'confirmed');
    const last = stages[stages.length - 1];
    const testOk = stages[0]?.kind === 'test' && stages[0].state === 'confirmed';
    return (
      <div>
        <Top title={done ? 'Готово' : failed ? 'Остановлено' : awaitOk ? 'Тест прошёл' : 'Отправка'} back={null} />
        <p><Addr a={dest} /></p>
        <div className="card">
          {stages.map((s, i) => (
            <div className="stage" key={i}>
              <span className={`dot ${s.state}`} />
              <div style={{ flex: 1 }}>
                <div className="between"><b>{STAGE_LABEL[s.kind]}</b><b>{fmt(s.amountRaw)} USDT</b></div>
                <div className="hint">{STATE_LABEL[s.state]}{s.error ? `: ${s.error}` : ''}</div>
                {s.txId && <button className="link" onClick={() => tg?.openLink(tronscanLink(w.state.explorerTx, s.txId!))}>Tronscan ›</button>}
              </div>
            </div>
          ))}
        </div>
        {notice === 'sent' && peer && <Banner kind="info">{peer.name}: отправлено «Проверь тест {fmt(stages[0]!.amountRaw).replace(/\.00$/, '')} USDT».</Banner>}
        {notice && notice !== 'sent' && <Banner kind="warn">Не удалось написать в Telegram: {notice}</Banner>}
        {awaitOk && !failed && (
          <>
            <Banner kind="info">Тест {fmt(stages[0]!.amountRaw)} USDT подтверждён в сети. Когда получатель скажет, что тест пришёл, нажмите кнопку ниже.</Banner>
            {err && <Banner kind="danger">{err}</Banner>}
            <button disabled={!pc} onClick={continueRest}>Отправить остаток {fmt(stages[stages.length - 1]!.amountRaw)} USDT</button>
            <button className="link" onClick={cancelRest}>Не отправлять остаток</button>
          </>
        )}
        {!awaitOk && !done && !failed && <Banner kind="info">Не закрывайте кошелёк, пока идёт отправка.</Banner>}
        {failed && (
          <>
            {testOk && <Banner kind="warn">Тестовые {fmt(stages[0]!.amountRaw)} USDT уже у получателя. Остаток не отправлен.</Banner>}
            <button onClick={() => { setPinErr(''); setStep('pin'); }}>{testOk ? 'Повторить остаток' : 'Повторить'}</button>
          </>
        )}
        {done && last?.txId && (
          <>
            <Banner kind="info">
              {copied === 'auto' ? 'Ссылка на итоговую транзакцию в Tronscan скопирована.' : copied === 'manual' ? 'Скопировано.' : 'Скопируйте ссылку на итоговую транзакцию:'}
              <div className="mono" style={{ fontSize: 12, marginTop: 6 }}>{tronscanLink(w.state.explorerTx, last.txId)}</div>
            </Banner>
            {peer && linkSent === 'sending' && <Banner kind="info">Отправляю ссылку {peer.name} в Telegram…</Banner>}
            {peer && linkSent === 'sent' && <Banner kind="info">✓ Ссылка на перевод отправлена {peer.name} в Telegram.</Banner>}
            {peer && linkSent && linkSent !== 'sent' && linkSent !== 'sending' && (
              <Banner kind="warn">Не удалось отправить ссылку {peer.name}: {linkSent}
                <button className="secondary" style={{ marginTop: 8 }} onClick={() => sendLink(peer, last.txId!, stages.find((s) => s.kind === 'test')?.txId)}>Отправить ещё раз</button>
              </Banner>
            )}
            {copied !== 'auto' && (
              <button onClick={async () => setCopied((await copy(tronscanLink(w.state.explorerTx, last.txId!))) ? 'manual' : 'no')}>Скопировать ссылку</button>
            )}
            <p />
            {!noteSaved ? (
              <div className="card">
                <b>Комментарий к платежу</b>
                <p className="hint" style={{ margin: '4px 0 8px' }}>Обязательно. Сохранится {stages.length > 1 ? 'к обоим переводам' : 'к переводу'}.</p>
                <textarea rows={2} maxLength={200} style={{ marginBottom: 8 }} placeholder="За что платёж, кому…" value={note} onChange={(e) => setNote(e.target.value)} />
                {noteErr && <Banner kind="danger">{noteErr}</Banner>}
                <button disabled={!note.trim() || noteBusy} onClick={saveNote}>Сохранить комментарий</button>
              </div>
            ) : (
              <>
                <Banner kind="info">Комментарий сохранён.</Banner>
                {!pc?.contactName && !contactSaved && (
                  <div className="card">
                    <b>Сохранить получателя в контакты?</b>
                    <p className="hint" style={{ margin: '4px 0 8px' }}>В следующий раз адрес можно будет выбрать по имени, а похожий адрес-подделка будет помечен.</p>
                    <div className="row">
                      <input style={{ flex: 3 }} value={newName} maxLength={64} placeholder="Имя" onChange={(e) => setNewName(e.target.value)} />
                      <button className="secondary" style={{ flex: 1 }} disabled={!newName.trim()} onClick={async () => { await api.addContact(dest, newName.trim()); setContactSaved(true); }}>OK</button>
                    </div>
                  </div>
                )}
                {contactSaved && <Banner kind="info">Контакт сохранён. Добавить его в белый список можно в разделе «Контакты».</Banner>}
                <button className="secondary" onClick={() => navigate('')}>На главную</button>
              </>
            )}
          </>
        )}
      </div>
    );
  }

  if (step === 'confirm' && pc && amountRaw) {
    const n = plan.length;
    const totalFee = BigInt(feePer) * BigInt(n);
    const trxAfter = BigInt(pc.trxSun) - totalFee;
    const enoughTrx = BigInt(pc.trxSun) >= totalFee;
    return (
      <div>
        <Top title="Подтверждение" back={null} />
        <div className="card">
          <div className="hint">Получатель{pc.contactName ? ` · ${pc.contactName}` : ''}</div>
          <p style={{ fontSize: 17 }}><Addr a={dest} /></p>
          <div className="hint">Сумма</div>
          <div className="big">{fmt(amountRaw)} <span style={{ fontSize: 18 }}>USDT</span></div>
          {rate != null && <div className="rub">{rub(amountRaw, rate)}</div>}
        </div>
        <div className="card">
          {plan.map((p, i) => (
            <div className="between" key={i} style={{ padding: '4px 0' }}>
              <span>{i + 1}. {STAGE_LABEL[p.kind]}</span><b>{fmt(p.amountRaw)} USDT</b>
            </div>
          ))}
          {n === 2 && <p className="hint">Остаток уйдёт только после вашего подтверждения кнопкой, когда получатель скажет, что тест пришёл.</p>}
          {peer && <p className="hint">После перевода {peer.name} сразу получит от вас в Telegram сумму и ссылку на Tronscan.</p>}
          {n === 2 && peer && <p className="hint">После теста {peer.name} получит от вас в Telegram: «Проверь тест {fmt(plan[0]!.amountRaw).replace(/\.00$/, '')} USDT».</p>}
        </div>
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h2>Комиссия сети</h2>
          {pc.rentFeeSun != null && (
            <button className={`choice${useRent ? ' on' : ''}`} onClick={() => setFeeMode('rent')}>
              <span className="radio" />
              <span style={{ flex: 1 }}>
                <span className="fee"><b>Аренда энергии</b><b>≈ {fmt(pc.rentFeeSun * n)} TRX</b></span>
                <span className="hint">Дешевле в {(pc.feeSun / pc.rentFeeSun).toFixed(1).replace('.', ',')} раза. Энергия арендуется на ваш адрес за несколько секунд до подписи, оплата с баланса CatFee.</span>
              </span>
            </button>
          )}
          <button className={`choice${!useRent ? ' on' : ''}`} onClick={() => setFeeMode('burn')}>
            <span className="radio" />
            <span style={{ flex: 1 }}>
              <span className="fee"><b>Сжечь TRX</b><b>≈ {fmt(pc.feeSun * n)} TRX</b></span>
              <span className="hint">Без посредников: сеть списывает TRX с вашего адреса.</span>
            </span>
          </button>
          {pc.rentFeeSun == null && <p className="hint">Аренда энергии сейчас недоступна, комиссия будет оплачена сжиганием TRX.</p>}
          <div className="between" style={{ marginTop: 4 }}><span className="hint">Итого за {n === 2 ? '2 перевода' : 'перевод'}</span><b>{fmt(totalFee)} TRX</b></div>
          <div className="between"><span className="hint">TRX после отправки</span><span>{fmt(trxAfter > 0n ? trxAfter : 0n)} TRX</span></div>
        </div>
        {pc.similarTo && (
          <Banner kind="danger">
            <b>Осторожно: адрес похож на {pc.similarTo.name ? `«${pc.similarTo.name}»` : 'адрес из вашей истории'}, но это другой адрес.</b> Совпадают только первые и последние символы. Так выглядит подмена адреса.
            <div style={{ marginTop: 6 }}>Известный: <Addr a={pc.similarTo.address} /></div>
            <div>Сейчас: <Addr a={dest} /></div>
          </Banner>
        )}
        {!pc.recipientActivated && <Banner kind="warn">У получателя ещё нет USDT, первый перевод будет дороже.</Banner>}
        {!enoughTrx && <Banner kind="danger">Не хватает TRX на {n === 2 ? 'оба перевода' : 'комиссию'}. Пополните TRX на свой адрес.</Banner>}
        {!pc.enoughUsdt && <Banner kind="danger">Не хватает USDT.</Banner>}
        {needCheck && (
          <Banner kind="warn">
            Сумма больше 10 000 USDT{pc.newRecipient ? ', и на этот адрес вы ещё не отправляли' : ''}. Сверьте адрес с источником.
            <label className="check"><input type="checkbox" checked={newAddrOk} onChange={(e) => setNewAddrOk(e.target.checked)} /> Адрес проверен</label>
          </Banner>
        )}
        <button disabled={!enoughTrx || !pc.enoughUsdt || (needCheck && !newAddrOk)} onClick={() => { setPinErr(''); setStages([]); setNotice(''); setStep('pin'); }}>Подтвердить PIN-кодом</button>
        <button className="link" onClick={() => setStep('form')}>Изменить</button>
      </div>
    );
  }

  return (
    <div>
      <Top title="Отправить USDT" />
      {w.state.network === 'nile' && <Banner kind="info">Тестовая сеть Nile.</Banner>}
      {peers && peers.length > 0 && (
        <div className="card">
          <h2 style={{ marginBottom: 12 }}>Кому{peer ? `: ${peer.name}` : ''}</h2>
          <PeerRow peers={peers} selected={peer?.id} onPick={(p) => setPeer(peer?.id === p.id ? null : p)} />
          {peer && !sugg && !suggErr && <p className="hint" style={{ marginTop: 10 }}>Ищу адрес и сумму в последних сообщениях…</p>}
          {suggErr && <p className="err" style={{ marginTop: 10 }}>{suggErr}</p>}
          {sugg && sugg.length === 0 && <p className="hint" style={{ marginTop: 10 }}>В последних 30 сообщениях адреса TRON нет. Введите его вручную.</p>}
          {sugg && sugg.map((s) => (
            <div key={s.address + s.messageId} className="sheet" style={{ background: 'var(--bg)', marginTop: 10 }}>
              <div className="between"><span className="hint">{s.fromMe ? 'Вы писали' : `${peer?.name} писал(а)`} · {new Date(s.date).toLocaleDateString('ru-RU')}</span>{s.amount && <b>{s.amount} USDT</b>}</div>
              <Addr a={s.address} />
              {(() => { const sim = findSimilar(s.address, contacts); return sim ? <span className="err"><b>Похож на контакт «{sim.name}», но это другой адрес.</b> Возможна подмена.</span> : null; })()}
              {s.sentBefore ? <span className="hint">Вы уже отправляли на этот адрес{s.contactName ? ` (${s.contactName})` : ''}</span> : <span className="hint">Новый адрес: сверьте его с собеседником</span>}
              <button onClick={() => applySuggestion(s)}>Подставить</button>
            </div>
          ))}
        </div>
      )}
      <label>Адрес получателя (TRC20)</label>
      <div className="row" style={{ alignItems: 'stretch' }}>
        <input style={{ flex: 4 }} className="mono" placeholder="T…" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value.trim())} />
        {tg?.showScanQrPopup && <button className="secondary" style={{ flex: 1 }} onClick={scan}>QR</button>}
      </div>
      {to && !toValid && <p className="err">Неверный адрес TRON</p>}
      {toValid && <p className="hint"><Addr a={dest} /></p>}
      {similar && (
        <Banner kind="danger"><b>Похож на контакт «{similar.name}», но это другой адрес.</b> Совпадают только первые и последние символы. Проверьте, откуда вы его взяли.<div style={{ marginTop: 6 }}><Addr a={similar.address} /></div></Banner>
      )}
      {contacts.length > 0 && (
        <select value="" onChange={(e) => e.target.value && setTo(e.target.value)} style={{ marginTop: 6 }}>
          <option value="">Выбрать из контактов…</option>
          {contacts.map((c) => <option key={c.address} value={c.address}>{c.trusted ? '★ ' : ''}{c.name}{c.label ? ` (${c.label})` : ''} — {c.address.slice(0, 6)}…{c.address.slice(-6)}</option>)}
        </select>
      )}
      <label>Сумма, USDT</label>
      <div className="row">
        <input style={{ flex: 4 }} inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <button className="secondary" style={{ flex: 1 }} disabled={balanceRaw === null} onClick={() => balanceRaw !== null && setAmount(fmt(balanceRaw, 0).replace(/\s/g, ''))}>Всё</button>
      </div>
      {amountRaw !== null && amountRaw > 0n && rate != null && <p className="hint">{rub(amountRaw, rate)} по курсу {rate.toLocaleString('ru-RU')} ₽</p>}
      {balanceRaw !== null && <p className="hint">Доступно: {fmt(balanceRaw)} USDT</p>}
      {amount && amountRaw === null && <p className="err">Неверная сумма (не больше 6 знаков после точки)</p>}
      {bal && plan.length > 0 && (() => {
        const burn = BigInt(bal.typicalFeeSun) * BigInt(plan.length);
        const rent = bal.rentFeeSun != null ? BigInt(bal.rentFeeSun) * BigInt(plan.length) : null;
        const have = BigInt(bal.trxSun);
        const need = rent ?? burn;
        return (
          <div className="card" style={{ padding: '10px 14px' }}>
            <div className="fee"><span className="hint">Комиссия{plan.length === 2 ? ' за 2 перевода' : ''}</span><span>≈ {rent != null ? `${fmt(rent)} TRX с арендой · ${fmt(burn)} без` : `${fmt(burn)} TRX`}</span></div>
            <div className="fee"><span className="hint">TRX на адресе</span><span style={{ color: have < need ? 'var(--danger)' : undefined }}>{fmt(have)} TRX</span></div>
            {have < need && <p className="err" style={{ marginTop: 6 }}>TRX не хватит на комиссию. Пополните TRX на свой адрес.</p>}
          </div>
        );
      })()}
      {plan.length === 1 && amountRaw !== null && amountRaw > 11_000_000n && <p className="hint">До 10 000 USDT перевод уходит одним платежом, без теста.</p>}
      {plan.length === 2 && <p className="hint">Больше 10 000 USDT: сначала уйдёт тест {fmt(plan[0]!.amountRaw)} USDT, остаток {fmt(plan[1]!.amountRaw)} USDT — только когда вы подтвердите кнопкой. </p>}
      {err && <Banner kind="danger">{err}</Banner>}
      <p />
      <button disabled={!toValid || !amountRaw || busy} onClick={review}>{busy ? 'Проверяю…' : 'Дальше'}</button>
    </div>
  );
}

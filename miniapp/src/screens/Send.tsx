import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type Balance, type Contact, type FeeMode, type Peer, type Precheck } from '../lib/api';
import { findSimilar } from '../lib/poison';
import { fmt, fmtInput, parseUsdt, plural, shortAddr, typeAmount } from '../lib/money';
import { categories } from '../lib/ops';
import { buildSignedTransfer, isTronAddress } from '../lib/wallet';
import { NO_TEST_UP_TO_RAW, planTransfers, tronscanLink, type PlannedTransfer } from '../lib/sendplan';
import { useWallet } from '../wallet-context';
import { Addr, Avatar, Banner, Keypad, Option, PinPad, Row, Sheet, Top, confirmMsg, copy, hashQuery, navigate } from '../ui';
import { Icon } from '../icons';
import { haptic, tg } from '../lib/telegram';
import { bioEnabled, bioLabel, pinByBio } from '../lib/biometric';
import { rub, useRubRate } from '../lib/rate';
import { Whom, type Picked } from './Whom';
import { CategoryChips } from './Ops';

type Step = 'whom' | 'fake' | 'amount' | 'confirm' | 'pin' | 'run';
type StageState = 'wait' | 'rent' | 'sign' | 'sent' | 'confirmed' | 'failed';
interface Stage extends PlannedTransfer { state: StageState; txId?: string; error?: string }
interface Source { peerId: string; messageId: number; address: string }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Тест ушёл, остаток ждёт кнопки владельца. Хранится, чтобы не потерять после блокировки. */
const PENDING_KEY = 'pending_rest_v1';
interface PendingRest {
  to: string; amount: string; peer: Peer | null; feeMode?: FeeMode;
  source: Source | null;
  stages: Array<Omit<Stage, 'amountRaw'> & { amountRaw: string }>;
}
export function loadPendingRest(): PendingRest | null {
  try { return JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null') as PendingRest | null; } catch { return null; }
}
const clearPendingRest = () => localStorage.removeItem(PENDING_KEY);

const STAGE_LABEL: Record<PlannedTransfer['kind'], string> = { test: 'Тест', rest: 'Остаток', single: 'Перевод' };
const STATE_LABEL: Record<StageState, string> = {
  wait: 'ожидает',
  rent: 'арендую энергию…',
  sign: 'подписываю…',
  sent: 'ждём подтверждения в сети…',
  confirmed: 'подтверждён',
  failed: 'ошибка',
};
const STAGE_CLASS: Record<StageState, string> = { wait: '', rent: ' busy', sign: ' busy', sent: ' busy', confirmed: ' done', failed: ' bad' };

export function Send() {
  const w = useWallet();
  const [step, setStep] = useState<Step>('whom');
  const [to, setTo] = useState('');
  /** Сообщение в Telegram, откуда взят адрес (ссылка сохранится в истории) */
  const [source, setSource] = useState<Source | null>(null);
  /** Сумма, как её набирают: «12000,5» */
  const [amount, setAmount] = useState('');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [bal, setBal] = useState<Balance | null>(null);
  const [cats, setCats] = useState<string[]>([]);
  const [feeMode, setFeeMode] = useState<FeeMode>('rent');
  const [feeSheet, setFeeSheet] = useState(false);
  const [bio, setBio] = useState(false);
  const rate = useRubRate();
  /** Знакомый адрес, на который похож выбранный, и похожий адрес, который владелец всё же решил использовать */
  const [real, setReal] = useState<{ address: string; name: string | null } | null>(null);
  const [fakeOk, setFakeOk] = useState('');
  const [pc, setPc] = useState<Precheck | null>(null);
  const [err, setErr] = useState('');
  const [pinErr, setPinErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [addrOk, setAddrOk] = useState(false);
  const [stages, setStages] = useState<Stage[]>([]);
  /** Тест подтверждён в сети, ждём, пока владелец нажмёт «Отправить остаток» */
  const [awaitOk, setAwaitOk] = useState(false);
  /** Сообщение «Проверь тест …» собеседнику после подтверждения теста: 'sent' или текст ошибки */
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);
  /** Ссылка на перевод собеседнику в Telegram: '' (не отправляли), 'sending', 'sent' или текст ошибки */
  const [linkSent, setLinkSent] = useState('');
  const keyRef = useRef<{ privateKey: string; address: string } | null>(null);
  const running = useRef(false);
  const [peer, setPeer] = useState<Peer | null>(() => {
    const q = hashQuery();
    const id = q.get('peer');
    return id ? { id, name: q.get('name') ?? '', username: null } : null;
  });

  const sendLink = (p: Peer, txId: string) => {
    setLinkSent('sending');
    api.tgSendTxLink(p.id, txId).then(() => setLinkSent('sent')).catch((e) => setLinkSent((e as Error).message));
  };

  useEffect(() => {
    void bioEnabled().then(setBio);
    const direct = hashQuery().get('to');
    api.contacts().then((c) => {
      setContacts(c);
      if (direct && isTronAddress(direct)) pick({ address: direct, peer: null }, c);
    }).catch(() => undefined);
    api.balance().then(setBal).catch(() => undefined);
    api.transactions({ limit: 200 }).then((r) => setCats(categories(r))).catch(() => setCats(categories([])));
    api.settings().then((s) => { if (!loadPendingRest()?.feeMode || hashQuery().get('resume') !== '1') setFeeMode(s.feeMode); }).catch(() => undefined);
    return () => { keyRef.current = null; };
  }, []);

  // Возврат к остатку, который ждёт кнопки (после блокировки или с главной).
  useEffect(() => {
    if (hashQuery().get('resume') !== '1') return;
    const p = loadPendingRest();
    if (!p) return;
    setTo(p.to); setAmount(p.amount.replace('.', ',')); setPeer(p.peer); setSource(p.source); if (p.feeMode) setFeeMode(p.feeMode);
    const st = p.stages.map((s) => ({ ...s, amountRaw: BigInt(s.amountRaw) }));
    setStages(st);
    setStep('run');
    setAwaitOk(true);
    const rest = st.find((s) => s.state !== 'confirmed');
    if (rest) api.precheck(p.to, rest.amountRaw).then(setPc).catch((e) => setErr((e as Error).message));
  }, []);

  let amountRaw: bigint | null = null;
  try { amountRaw = amount ? parseUsdt(amount.replace(/,$/, '')) : null; } catch { amountRaw = null; }
  if (amountRaw === 0n) amountRaw = null;
  const dest = to;
  const usdtContract = w.state.usdtContract;
  const plan = amountRaw ? planTransfers(amountRaw) : [];
  const useRent = feeMode === 'rent' && pc?.rentFeeSun != null;
  const feePer = pc ? (useRent ? pc.rentFeeSun! : pc.feeSun) : 0;
  /** Галочка «Адрес проверен»: только для сумм больше 10 000 USDT и не для проверенных контактов ★ */
  const needCheck = !!pc && !!amountRaw && amountRaw > NO_TEST_UP_TO_RAW && !pc.trusted;
  const contact = contacts.find((c) => c.address === dest);
  const payee = contact?.name ?? pc?.contactName ?? peer?.name ?? '';
  const peerName = peer?.name.split(' ')[0] ?? '';
  const total = stages.reduce((s, x) => s + x.amountRaw, 0n);

  /** Адрес выбран: похожий на знакомый сначала показываем рядом с настоящим. */
  const pick = (p: Picked, known = contacts) => {
    setErr('');
    if (p.address === usdtContract) { setErr('Это адрес контракта USDT, а не кошелька. Перевод туда потеряется.'); return; }
    if (p.address === w.state.address) { setErr('Это ваш собственный адрес.'); return; }
    if (p.address !== dest) setAddrOk(false);
    setTo(p.address);
    setPeer(p.peer);
    setPc(null);
    setSource(p.peer && p.suggestion ? { peerId: p.peer.id, messageId: p.suggestion.messageId, address: p.address } : null);
    if (p.suggestion?.amount) setAmount(p.suggestion.amount.replace('.', ','));
    const sim = findSimilar(p.address, known);
    if (sim && fakeOk !== p.address) { setReal(sim); setStep('fake'); return; }
    setStep('amount');
  };

  const review = async () => {
    setErr('');
    if (!amountRaw || busy) return;
    setBusy(true);
    try {
      const r = await api.precheck(dest, amountRaw);
      setPc(r);
      setAddrOk(false);
      // Сервер знает и адреса из истории, а не только контакты.
      if (r.similarTo && fakeOk !== dest) { setReal(r.similarTo); setStep('fake'); } else setStep('confirm');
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
    // Повтор после «нет подтверждения»: прошлый перевод мог всё же пройти, второй раз не отправляем.
    if (st.txId) {
      const s = await api.txStatus(st.txId);
      if (s.status === 'confirmed') { update(i, { state: 'confirmed', error: undefined }); return st.txId; }
      if (s.status === 'pending') throw new Error('Прошлый перевод ещё может пройти. Повторите через пару минут.');
    }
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
      w.keepAwake();
      await sleep(3000);
      const s = await api.txStatus(txID).catch(() => null);
      if (s?.status === 'confirmed') { update(i, { state: 'confirmed' }); return txID; }
      if (s?.status === 'failed') throw new Error(s.failReason || 'Транзакция не прошла');
    }
    throw new Error('Нет подтверждения 3 минуты. Проверьте в Tronscan, прежде чем повторять.');
  };

  /** Выполнить этапы, начиная с from (для остатка и повтора). */
  const runFrom = async (list: Stage[], from: number) => {
    if (running.current) return;
    running.current = true;
    let lastTx = '';
    try {
      for (let i = from; i < list.length; i++) {
        try {
          lastTx = await runOne(i, list[i]!);
        } catch (e) {
          update(i, { state: 'failed', error: (e as Error).message });
          haptic('error');
          keyRef.current = null;
          return;
        }
        if (list[i]!.kind === 'test' && i + 1 < list.length) {
          if (peer) api.tgTestNotice(peer.id, lastTx).then(() => setNotice('sent')).catch((e) => setNotice((e as Error).message));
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
      }
    } finally {
      running.current = false;
    }
    keyRef.current = null;
    clearPendingRest();
    haptic('success');
    if (peer) sendLink(peer, lastTx);
    setCopied(await copy(tronscanLink(w.state.explorerTx, lastTx)));
  };

  /** Подписать: сразу по Face ID, если он включён, иначе (или при отказе) PIN-кодом. */
  const sign = async () => {
    setPinErr('');
    const pin = bio ? await pinByBio('Подписать перевод') : null;
    if (pin) await onPin(pin);
    else setStep('pin');
  };

  const continueRest = async () => {
    const restIdx = stages.findIndex((s) => s.state !== 'confirmed');
    if (restIdx < 0 || !pc) return;
    if (!keyRef.current) { await sign(); return; }
    setAwaitOk(false);
    void runFrom(stages, restIdx);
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
      setStep('pin');
      haptic('error');
      return;
    } finally {
      setBusy(false);
    }
    // повтор и остаток: продолжаем с первого незавершённого этапа
    const existing = stages.length ? stages : plan.map((p) => ({ ...p, state: 'wait' as StageState }));
    const from = Math.max(0, existing.findIndex((s) => s.state !== 'confirmed'));
    setStages(existing);
    setAwaitOk(false);
    setStep('run');
    void runFrom(existing, from);
  };

  // ---------- экраны ----------

  if (step === 'whom')
    return (
      <Whom contacts={contacts} error={err} peer={peer} setPeer={(p) => { setErr(''); setPeer(p); }} onPick={(p) => pick(p)} />
    );

  if (step === 'fake' && real)
    return (
      <div>
        <Top title="Кому" back={() => setStep('whom')} />
        <div className="center" style={{ margin: '16px 0 10px' }}>
          <span className="err"><Icon name="warn" size={52} width={1.5} /></span>
          <h1 style={{ fontSize: 26, lineHeight: 1.2, margin: '6px 0 10px' }}>{real.name ? <>Это не адрес<br />«{real.name}»</> : <>Это не тот адрес,<br />который вы знаете</>}</h1>
          <p className="hint" style={{ fontSize: 15 }}>Начало и конец похожи, середина другая.<br />Так подменяют адреса.</p>
        </div>
        <div className="card"><p className="hint" style={{ marginBottom: 8 }}>{source ? 'Вам прислали' : 'Вы выбрали'}</p><Addr a={dest} diff={real.address} /></div>
        <div className="card"><p className="hint" style={{ marginBottom: 8 }}>{real.name ? `«${real.name}» в контактах` : 'Адрес из вашей истории'}</p><Addr a={real.address} /></div>
        <div className="foot">
          <button onClick={() => { setTo(real.address); setSource(null); setPc(null); setStep('amount'); }}>{real.name ? 'Взять адрес из контактов' : 'Взять адрес из истории'}</button>
          <button className="link red" onClick={() => { setFakeOk(dest); setStep('amount'); }}>Всё равно использовать другой</button>
        </div>
      </div>
    );

  if (step === 'amount') {
    const balanceRaw = bal ? BigInt(bal.usdtRaw) : null;
    const over = amountRaw != null && balanceRaw != null && amountRaw > balanceRaw;
    const len = fmtInput(amount).length;
    return (
      <AmountScreen onKey={(k) => setAmount((a) => typeAmount(a, k))}>
        <Top title="Сколько" back={() => setStep('whom')} />
        <button className="payee" onClick={() => setStep('whom')}>
          <Avatar small name={payee || undefined} trusted={contact?.trusted} icon={payee ? undefined : 'up'} />
          <span>{payee || 'Новый адрес'}<span className="hint mono">{shortAddr(dest)}</span></span>
        </button>
        <div className="sum" style={{ margin: '12px 0 4px' }}>
          <span className="num" style={{ fontSize: len > 11 ? 40 : len > 8 ? 52 : 66 }} aria-live="polite">{fmtInput(amount)}</span>
          <span className="hint">USDT{amountRaw && rate != null ? ` · ${rub(amountRaw, rate)}` : ''}</span>
        </div>
        <div className="between">
          <span className={over ? 'err' : 'hint'} style={{ fontSize: 15 }}>{balanceRaw === null ? '\u00a0' : over ? `Не хватает, доступно ${fmt(balanceRaw)}` : `Доступно ${fmt(balanceRaw)}`}</span>
          <button className="link" disabled={!balanceRaw} onClick={() => setAmount(fmt(balanceRaw!).replace(/\s/g, ''))}>Всё</button>
        </div>
        {plan.length === 2 && (
          <div className="card plan">
            <div className="between"><span>Сначала тест</span><b>{fmt(plan[0]!.amountRaw)} USDT</b></div>
            <div className="between"><span>Остаток по вашей кнопке</span><b>{fmt(plan[1]!.amountRaw)} USDT</b></div>
          </div>
        )}
        {err && <Banner kind="danger">{err}</Banner>}
        <div className="foot">
          <Keypad compact onKey={(k) => setAmount((a) => typeAmount(a, k))} left={<button aria-label="Запятая" onClick={() => setAmount((a) => typeAmount(a, ','))}>,</button>} />
          <button disabled={!amountRaw || busy || over} onClick={review}>{busy ? 'Проверяю…' : 'Проверить перевод'}</button>
        </div>
      </AmountScreen>
    );
  }

  if (step === 'pin')
    return (
      <div>
        <PinPad title="Введите PIN" hint={stages.length ? `Отправить ${fmt(stages.find((s) => s.state !== 'confirmed')?.amountRaw ?? 0n)} USDT` : `Подписать ${plan.length === 2 ? 'тест и остаток, всего' : 'перевод на'} ${fmt(amountRaw ?? 0n)} USDT`} error={pinErr} busy={busy} onDone={onPin}
          onBiometric={bio ? async () => { const p = await pinByBio('Подписать перевод'); if (p) await onPin(p); } : undefined} bioLabel={bioLabel()}
          onCancel={() => setStep(stages.length ? 'run' : 'confirm')} />
      </div>
    );

  if (step === 'confirm' && pc && amountRaw) {
    const n = plan.length;
    const totalFee = BigInt(feePer) * BigInt(n);
    const enoughTrx = BigInt(pc.trxSun) >= totalFee;
    const role = [contact?.label, pc.trusted ? 'проверенный адрес' : pc.newRecipient ? 'первый перевод на этот адрес' : 'вы уже отправляли'].filter(Boolean).join(' · ');
    return (
      <div>
        <Top title="Проверьте перевод" back={() => setStep('amount')} />
        <div className="sum">
          <span className="num lg">{fmt(amountRaw)} <small>USDT</small></span>
          {rate != null && <span className="hint">{rub(amountRaw, rate)}</span>}
        </div>
        <div className="card">
          <div className="between" style={{ marginBottom: 12 }}>
            <Avatar small name={payee || undefined} trusted={pc.trusted} icon={payee ? undefined : 'up'} />
            <span className="grow"><b>{payee || 'Новый адрес'}</b><br /><span className="hint">{role}</span></span>
          </div>
          <Addr a={dest} diff={pc.similarTo?.address} />
        </div>
        {pc.similarTo && <Banner kind="danger"><b>Адрес только похож на {pc.similarTo.name ? `«${pc.similarTo.name}»` : 'знакомый вам'}.</b> Отличия выделены красным.</Banner>}
        {n === 2 ? (
          <div className="card">
            <div className="step"><span>1</span><div className="grow"><div className="between"><span>Тест уйдёт сразу</span><b>{fmt(plan[0]!.amountRaw)}</b></div>{peer && <div className="hint">{peerName}: «Проверь тест {fmt(plan[0]!.amountRaw)} USDT» от вас в Telegram</div>}</div></div>
            <div className="step me"><span>2</span><div className="grow">Вы нажмёте «Отправить остаток»</div></div>
            <div className="step"><span>3</span><div className="grow"><div className="between"><span>Остаток</span><b>{fmt(plan[1]!.amountRaw)}</b></div>{peer && <div className="hint">{peerName}: сумма остатка и ссылка на Tronscan</div>}</div></div>
          </div>
        ) : peer && <p className="hint" style={{ padding: '0 14px' }}>После перевода {peerName} получит от вас в Telegram сумму и ссылку на Tronscan.</p>}
        <button className="feeline" onClick={() => setFeeSheet(true)}>
          <span className="hint">Комиссия, {useRent ? 'аренда энергии' : 'сжигание TRX'}</span><span>≈ {fmt(totalFee)} TRX <Icon name="right" size={16} /></span>
        </button>
        {!pc.recipientActivated && <Banner kind="warn">У получателя ещё нет USDT, первый перевод будет дороже.</Banner>}
        {!enoughTrx && <Banner kind="danger">Не хватает TRX на {n === 2 ? 'оба перевода' : 'комиссию'}: на адресе {fmt(pc.trxSun)}. Пополните TRX на свой адрес.</Banner>}
        {!pc.enoughUsdt && <Banner kind="danger">Не хватает USDT.</Banner>}
        <div className="foot">
          {needCheck && <label className="check"><input type="checkbox" checked={addrOk} onChange={(e) => setAddrOk(e.target.checked)} /> Адрес проверен, сверил с источником</label>}
          <button disabled={!enoughTrx || !pc.enoughUsdt || busy || (needCheck && !addrOk)} onClick={() => { setStages([]); setNotice(''); void sign(); }}>{bio && <Icon name="face" size={22} />}Подписать {bio ? `по ${bioLabel()}` : 'PIN-кодом'}</button>
        </div>
        {feeSheet && (
          <Sheet title={`Комиссия за ${n} ${plural(n, 'перевод', 'перевода', 'переводов')}`} onClose={() => setFeeSheet(false)}>
            <Option on={useRent} title="Аренда энергии" hint={pc.rentFeeSun != null ? `Дешевле в ${(pc.feeSun / pc.rentFeeSun).toFixed(1).replace('.', ',')} раза, с баланса CatFee` : 'Сейчас недоступна'} value={pc.rentFeeSun != null ? `≈ ${fmt(pc.rentFeeSun * n)} TRX` : ''} onClick={() => { if (pc.rentFeeSun != null) setFeeMode('rent'); setFeeSheet(false); }} />
            <Option on={!useRent} title="Сжигание TRX" hint="Без посредников, TRX с вашего адреса" value={`≈ ${fmt(pc.feeSun * n)} TRX`} onClick={() => { setFeeMode('burn'); setFeeSheet(false); }} />
            <p className="hint" style={{ marginTop: 6 }}>На адресе {fmt(pc.trxSun)} TRX. Выбор действует для этого перевода, постоянный способ задаётся в настройках.</p>
          </Sheet>
        )}
      </div>
    );
  }

  // ---------- выполнение ----------
  const failed = stages.find((s) => s.state === 'failed');
  const done = stages.length > 0 && stages.every((s) => s.state === 'confirmed');
  const last = stages[stages.length - 1];
  const test = stages[0]?.kind === 'test' ? stages[0] : null;
  const testOk = test?.state === 'confirmed';

  if (done && last?.txId)
    return (
      <Done hashes={stages.flatMap((s) => (s.txId ? [s.txId] : []))} link={tronscanLink(w.state.explorerTx, last.txId)} total={total}
        detail={test ? `Тест ${fmt(test.amountRaw)} и остаток ${fmt(last.amountRaw)} подтверждены` : 'Подтверждён в сети'}
        payee={payee || shortAddr(dest)} cats={cats} copied={copied} setCopied={setCopied}
        peerName={peer ? peerName : ''} linkSent={linkSent} resend={() => peer && sendLink(peer, last.txId!)}
        newAddress={contact || pc?.contactName ? null : dest} />
    );

  return (
    <div>
      <Top title={failed ? 'Остановлено' : awaitOk ? 'Тест подтверждён' : 'Отправка'} back={awaitOk || failed ? '' : null} />
      <div className="sum">
        <span className="num lg">{fmt(awaitOk && last ? last.amountRaw : total)} <small>USDT</small></span>
        <span className="hint">{awaitOk ? `осталось отправить · ${payee || shortAddr(dest)}` : payee || shortAddr(dest)}</span>
      </div>
      <div className="card">
        {stages.map((s, i) => (
          <div className={`step${STAGE_CLASS[s.state]}`} key={i}>
            <span>{s.state === 'confirmed' ? <Icon name="check" size={14} width={2.6} /> : i + 1}</span>
            <div className="grow">
              <div className="between"><b>{STAGE_LABEL[s.kind]}</b><b>{fmt(s.amountRaw)}</b></div>
              <div className={s.state === 'failed' ? 'err' : 'hint'}>{awaitOk && s.state === 'wait' ? 'ждёт вашей кнопки' : s.error ?? STATE_LABEL[s.state]}</div>
              {s.txId && <button className="link" style={{ paddingLeft: 0 }} onClick={() => tg?.openLink(tronscanLink(w.state.explorerTx, s.txId!))}>Tronscan</button>}
            </div>
          </div>
        ))}
      </div>
      {notice === 'sent' && test && <p className="hint center">{peerName}: отправлено «Проверь тест {fmt(test.amountRaw)} USDT».</p>}
      {notice && notice !== 'sent' && <Banner kind="warn">Не удалось написать в Telegram: {notice}</Banner>}
      {awaitOk && !failed && (
        <>
          <p className="center">Когда получатель скажет, что тест пришёл, отправьте остаток.</p>
          {err && <Banner kind="danger">{err}</Banner>}
          <div className="foot">
            <button disabled={!pc || busy} onClick={continueRest}>Отправить остаток {fmt(last!.amountRaw)} USDT</button>
            <button className="link red" onClick={cancelRest}>Не отправлять остаток</button>
          </div>
        </>
      )}
      {!awaitOk && !failed && <p className="hint center">Не закрывайте кошелёк, пока идёт отправка.</p>}
      {failed && (
        <>
          {testOk && <Banner kind="warn">Тест {fmt(test!.amountRaw)} USDT уже у получателя. Остаток не отправлен.</Banner>}
          <div className="foot"><button disabled={!pc || busy} onClick={() => void sign()}>{testOk ? 'Повторить остаток' : 'Повторить'}</button></div>
        </>
      )}
    </div>
  );
}

/** Экран суммы принимает и обычную клавиатуру (Telegram на компьютере, внешняя клавиатура). */
function AmountScreen({ onKey, children }: { onKey: (k: string) => void; children: ReactNode }) {
  const ref = useRef(onKey);
  ref.current = onKey;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^\d$/.test(e.key)) ref.current(e.key);
      else if (e.key === ',' || e.key === '.') ref.current(',');
      else if (e.key === 'Backspace') ref.current('back');
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
  return <div>{children}</div>;
}

function Done({ hashes, link, total, detail, payee, cats, copied, setCopied, peerName, linkSent, resend, newAddress }: {
  hashes: string[]; link: string; total: bigint; detail: string; payee: string; cats: string[];
  copied: boolean; setCopied: (v: boolean) => void; peerName: string; linkSent: string; resend: () => void; newAddress: string | null;
}) {
  const [category, setCategory] = useState('');
  const [note, setNote] = useState('');
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const finish = async () => {
    const text = note.trim() || category;
    setBusy(true);
    try {
      if (text) for (const h of hashes) await api.updateTx(h, { note: text, category: category || null });
      navigate('');
    } catch (e) {
      setErr(`Комментарий не сохранён: ${(e as Error).message}`);
      setBusy(false);
    }
  };
  const sentOk = linkSent === 'sent' || linkSent === 'sending' || !linkSent;
  return (
    <div>
      <div className="center">
        <div className="ring"><Icon name="check" size={36} width={2} /></div>
        <span className="num lg">{fmt(total)} <small>USDT</small></span>
        <p style={{ marginTop: 10 }}>Отправлено · {payee}</p>
        <p className="hint">{detail}</p>
      </div>
      <div className="group">
        {peerName && (sentOk
          ? <Row icon={<Icon name={linkSent === 'sent' ? 'check' : 'clock'} />} title={linkSent === 'sent' ? 'Ссылка отправлена в Telegram' : 'Отправляю ссылку в Telegram…'} />
          : <Row icon={<span className="err"><Icon name="warn" /></span>} title={<>Ссылка не ушла в Telegram, повторить<br /><span className="hint">{linkSent}</span></>} onClick={resend} />)}
        <Row icon={<Icon name={copied ? 'check' : 'link'} />} title={copied ? 'Ссылка скопирована' : 'Скопировать ссылку'} onClick={async () => setCopied(await copy(link))} />
        <Row icon={<Icon name="share" />} title="Открыть в Tronscan" onClick={() => tg?.openLink(link)} />
        {newAddress && !saved && !adding && <Row icon={<Icon name="plus" />} title="Сохранить получателя в контакты" onClick={() => setAdding(true)} />}
        {saved && <Row icon={<Icon name="check" />} title="Контакт сохранён" />}
      </div>
      {newAddress && adding && !saved && (
        <div className="row">
          <input value={name} maxLength={64} aria-label="Имя контакта" placeholder="Имя контакта" autoFocus onChange={(e) => setName(e.target.value)} />
          <button className="secondary small" disabled={!name.trim()} onClick={async () => { try { await api.addContact(newAddress, name.trim()); setSaved(true); } catch (e) { setErr((e as Error).message); } }}>Сохранить</button>
        </div>
      )}
      <b style={{ marginTop: 6 }}>За что платёж</b>
      <CategoryChips list={cats} value={category} onPick={setCategory} />
      <input value={note} maxLength={200} aria-label="Комментарий" placeholder="Уточнить словами" onChange={(e) => setNote(e.target.value)} />
      {err && <Banner kind="danger">{err}</Banner>}
      <div className="foot"><button disabled={busy} onClick={finish}>Готово</button></div>
    </div>
  );
}

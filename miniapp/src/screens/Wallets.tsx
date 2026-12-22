import { useEffect, useRef, useState } from 'react';
import { api, type Peer, type SweepPlan, type WalletInfo, type WalletsView } from '../lib/api';
import { fmt, shortAddr as short } from '../lib/money';
import { buildSignedTransfer, buildSignedTrxTransfer } from '../lib/wallet';
import { useWallet } from '../wallet-context';
import { Addr, Avatar, Banner, PinPad, Top, alertMsg, copy, hashQuery, navigate } from '../ui';
import { Icon } from '../icons';
import { haptic } from '../lib/telegram';
import { bioEnabled, bioLabel, pinByBio } from '../lib/biometric';
import { useRecentPeers } from './People';

const DAY = 86_400_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const RECEIVE_OPTIONS = [7, 30, 90];
const REMIND_OPTIONS = [0, 30, 60, 90];

export const days = (ms: number) => Math.max(0, Math.floor(ms / DAY));
export function daysWord(n: number) {
  return n % 10 === 1 && n % 100 !== 11 ? 'день' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'дня' : 'дней';
}
const date = (t: number) => new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });

/** Есть ли что переносить со старого адреса: USDT или заметный остаток TRX. */
export function hasLeftover(x: WalletInfo) {
  return x.status !== 'active' && (BigInt(x.usdtRaw ?? '0') > 0n || BigInt(x.trxSun ?? '0') >= 2_000_000n);
}

type StageKey = 'new' | 'trx' | 'rent' | 'usdt' | 'trx2';
type StageState = 'wait' | 'sign' | 'sent' | 'confirmed' | 'failed' | 'skip';
interface Stage { key: StageKey; title: string; state: StageState; detail?: string; txId?: string }

type Mode = { kind: 'rotate'; receiveDays: number } | { kind: 'sweep'; from: WalletInfo };

/**
 * Адреса кошелька и плановая смена: следующий адрес из той же сид-фразы становится текущим,
 * TRX и USDT переносятся на него с подписью на телефоне, старый адрес остаётся «на приёме».
 */
export function Wallets() {
  const w = useWallet();
  const [view, setView] = useState<WalletsView | null>(null);
  const [err, setErr] = useState('');
  const [step, setStep] = useState<'list' | 'plan' | 'pin' | 'run' | 'notify'>('list');
  const [mode, setMode] = useState<Mode>({ kind: 'rotate', receiveDays: 30 });
  const [plan, setPlan] = useState<SweepPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [pinErr, setPinErr] = useState('');
  const [bio, setBio] = useState(false);
  const [stages, setStages] = useState<Stage[]>([]);
  const [runErr, setRunErr] = useState('');
  const [done, setDone] = useState(false);
  const [newAddr, setNewAddr] = useState('');
  const started = useRef(false);

  const load = () => api.wallets().then(setView).catch((e) => setErr((e as Error).message));
  useEffect(() => {
    void load();
    void bioEnabled().then(setBio);
  }, []);
  // Ссылка из баннера на главной: сразу к переносу с этого адреса.
  useEffect(() => {
    const a = hashQuery().get('sweep');
    const x = a && view?.wallets.find((v) => v.address === a);
    if (x && step === 'list') void openSweep(x);
  }, [view]);

  const active = view?.wallets.find((x) => x.status === 'active');
  const old = view?.wallets.filter((x) => x.status !== 'active').sort((a, b) => b.index - a.index) ?? [];
  const nextIndex = Math.max(-1, ...(view?.wallets.map((x) => x.index) ?? [0])) + 1;

  const openRotate = async () => {
    if (!active) return;
    setErr('');
    setBusy(true);
    try {
      setPlan(await api.sweepPlan(active.address));
      setMode({ kind: 'rotate', receiveDays: 30 });
      setStep('plan');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const openSweep = async (from: WalletInfo) => {
    setErr('');
    setBusy(true);
    try {
      setPlan(await api.sweepPlan(from.address));
      setMode({ kind: 'sweep', from });
      setStep('plan');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const patch = (key: StageKey, p: Partial<Stage>) => setStages((s) => s.map((x) => (x.key === key ? { ...x, ...p } : x)));

  const waitTrx = async (txId: string) => {
    for (let n = 0; n < 60; n++) {
      w.keepAwake();
      await sleep(3000);
      const s = await api.trxStatus(txId).catch(() => null);
      if (s?.status === 'confirmed') return;
      if (s?.status === 'failed') throw new Error(s.failReason || 'Перевод TRX не прошёл');
    }
    throw new Error('Нет подтверждения 3 минуты. Проверьте в Tronscan, прежде чем повторять.');
  };
  const waitUsdt = async (txId: string) => {
    for (let n = 0; n < 60; n++) {
      w.keepAwake();
      await sleep(3000);
      const s = await api.txStatus(txId).catch(() => null);
      if (s?.status === 'confirmed') return;
      if (s?.status === 'failed') throw new Error(s.failReason || 'Перевод USDT не прошёл');
    }
    throw new Error('Нет подтверждения 3 минуты. Проверьте в Tronscan, прежде чем повторять.');
  };

  /** Перенос всего со старого адреса на текущий. Сервер примет только перевод на текущий адрес. */
  const move = async (key: { address: string; privateKey: string }) => {
    let p = await api.sweepPlan(key.address);
    // 1. TRX: активирует новый адрес, после этого перевод USDT на него дешевле.
    if (BigInt(p.trxMoveSun) > 0n) {
      patch('trx', { state: 'sign', detail: `${fmt(p.trxMoveSun)} TRX` });
      const tx = await buildSignedTrxTransfer({ privateKey: key.privateKey, from: key.address, to: p.to, amountSun: BigInt(p.trxMoveSun), refBlock: await api.refBlock() });
      const { txID } = await api.sweepBroadcast(tx, 'trx');
      patch('trx', { state: 'sent', txId: txID });
      await waitTrx(txID);
      patch('trx', { state: 'confirmed' });
      p = await api.sweepPlan(key.address);
    } else patch('trx', { state: 'skip', detail: 'нечего переносить' });

    // 2. Энергия и USDT.
    if (BigInt(p.usdtRaw) > 0n) {
      if (p.rentFeeSun != null) {
        patch('rent', { state: 'sign', detail: `≈ ${fmt(p.rentFeeSun)} TRX с баланса CatFee` });
        try {
          await api.rentEnergy(p.energy, key.address);
          patch('rent', { state: 'confirmed' });
        } catch (e) {
          if (BigInt(p.trxSun) < BigInt(p.burnFeeSun)) throw new Error(`Аренда не удалась (${(e as Error).message}), а TRX на старом адресе не хватает на комиссию сжиганием.`);
          patch('rent', { state: 'failed', detail: 'не удалась, комиссия сжиганием TRX' });
        }
      } else patch('rent', { state: 'skip', detail: `комиссия сжиганием ≈ ${fmt(p.burnFeeSun)} TRX` });
      patch('usdt', { state: 'sign', detail: `${fmt(p.usdtRaw)} USDT` });
      const tx = await buildSignedTransfer({
        privateKey: key.privateKey, from: key.address, to: p.to, amountRaw: BigInt(p.usdtRaw),
        usdtContract: w.state.usdtContract, feeLimitSun: p.feeLimitSun, refBlock: await api.refBlock(),
      });
      const { txID } = await api.sweepBroadcast(tx, 'usdt');
      patch('usdt', { state: 'sent', txId: txID });
      await waitUsdt(txID);
      patch('usdt', { state: 'confirmed' });
      p = await api.sweepPlan(key.address);
    } else {
      patch('rent', { state: 'skip' });
      patch('usdt', { state: 'skip', detail: 'USDT на адресе нет' });
    }

    // 3. TRX, который держали на комиссию сжиганием, больше не нужен.
    if (BigInt(p.trxMoveSun) >= 1_000_000n) {
      patch('trx2', { state: 'sign', detail: `${fmt(p.trxMoveSun)} TRX` });
      const tx = await buildSignedTrxTransfer({ privateKey: key.privateKey, from: key.address, to: p.to, amountSun: BigInt(p.trxMoveSun), refBlock: await api.refBlock() });
      const { txID } = await api.sweepBroadcast(tx, 'trx');
      patch('trx2', { state: 'sent', txId: txID });
      await waitTrx(txID);
      patch('trx2', { state: 'confirmed' });
    } else patch('trx2', { state: 'skip' });
  };

  const onPin = async (pin: string) => {
    if (started.current || !view) return;
    setBusy(true);
    setPinErr('');
    let keys;
    const from = mode.kind === 'rotate' ? active! : mode.from;
    const indexes = mode.kind === 'rotate' ? [from.index, nextIndex] : [from.index];
    try {
      keys = await w.unlockAccounts(pin, indexes);
    } catch (e) {
      setPinErr((e as Error).message);
      haptic('error');
      setBusy(false);
      return;
    }
    setBusy(false);
    if (keys[0]!.address !== from.address) {
      setPinErr('Этот адрес получен не из сид-фразы на этом телефоне: перенести с него отсюда нельзя.');
      return;
    }
    started.current = true;
    setRunErr('');
    setDone(false);
    const list: Stage[] = [
      ...(mode.kind === 'rotate' ? [{ key: 'new' as const, title: `Новый адрес №${nextIndex + 1}`, state: 'wait' as const }] : []),
      { key: 'trx', title: 'Перенос TRX', state: 'wait' },
      { key: 'rent', title: 'Энергия на перевод USDT', state: 'wait' },
      { key: 'usdt', title: 'Перенос USDT', state: 'wait' },
      { key: 'trx2', title: 'Остаток TRX', state: 'wait' },
    ];
    setStages(list);
    setStep('run');
    try {
      if (mode.kind === 'rotate') {
        const n = keys[1]!;
        patch('new', { state: 'sign', detail: short(n.address) });
        await api.rotate(n.address, nextIndex, mode.receiveDays);
        localStorage.setItem('address', n.address);
        localStorage.setItem('wallet_index', String(nextIndex));
        setNewAddr(n.address);
        patch('new', { state: 'confirmed', detail: `${short(n.address)} теперь текущий` });
      }
      await move(keys[0]!);
      setDone(true);
      haptic('success');
    } catch (e) {
      setRunErr((e as Error).message);
      setStages((s) => s.map((x) => (x.state === 'sign' || x.state === 'sent' ? { ...x, state: 'failed' } : x)));
      haptic('error');
    } finally {
      started.current = false;
      void load();
      await w.reload();
      window.dispatchEvent(new Event('wallet:refresh'));
    }
  };

  if (step === 'pin') {
    const what = mode.kind === 'rotate' ? 'Сменить адрес и перенести средства' : 'Перенести средства на текущий адрес';
    return (
      <div>
        <PinPad title="Введите PIN" hint={what} error={pinErr} busy={busy} onDone={onPin}
          onBiometric={bio ? async () => { const p = await pinByBio(what); if (p) await onPin(p); } : undefined} bioLabel={bioLabel()}
          onCancel={() => setStep('plan')} />
      </div>
    );
  }

  if (step === 'run') {
    const failed = !!runErr;
    return (
      <div>
        <Top title={done ? 'Готово' : failed ? 'Остановлено' : mode.kind === 'rotate' ? 'Смена адреса' : 'Перенос'} back={null} />
        <div className="card">
          {stages.map((s, i) => (
            <div key={s.key} className={`step${s.state === 'confirmed' ? ' done' : s.state === 'failed' ? ' bad' : s.state === 'sign' || s.state === 'sent' ? ' busy' : ''}`}>
              <span>{s.state === 'confirmed' ? <Icon name="check" size={14} width={2.6} /> : s.state === 'skip' ? '–' : i + 1}</span>
              <div className="grow">
                <div className="between"><b style={{ opacity: s.state === 'skip' ? 0.5 : 1 }}>{s.title}</b>{s.txId && <a className="accent" href={w.state.explorerTx + s.txId} target="_blank" rel="noreferrer">Tronscan</a>}</div>
                <div className="hint">{[s.detail, stageText(s.state)].filter(Boolean).join(' · ')}</div>
              </div>
            </div>
          ))}
        </div>
        {failed && (
          <Banner kind="warn">
            {runErr}
            <div style={{ marginTop: 6 }}>Ничего не потеряно: средства остались на старом адресе, его ключ в той же сид-фразе. Повторить перенос можно в разделе «Адреса кошелька».</div>
          </Banner>
        )}
        {done && mode.kind === 'rotate' && (
          <>
            <Banner kind="info">Новый адрес принимает платежи. Старый ещё {mode.receiveDays} {daysWord(mode.receiveDays)} на приёме: о каждом платеже на него бот напишет и предложит перенести.</Banner>
            <button onClick={() => setStep('notify')}>Сообщить новый адрес</button>
          </>
        )}
        {(done || failed) && <button className={done && mode.kind === 'rotate' ? 'secondary' : ''} onClick={() => { setStep('list'); navigate('wallets'); }}>К адресам</button>}
      </div>
    );
  }

  if (step === 'notify') return <NotifyPeers address={newAddr || w.state.address || ''} onClose={() => navigate('')} />;

  if (step === 'plan' && plan) {
    const rotating = mode.kind === 'rotate';
    const usdt = BigInt(plan.usdtRaw);
    const fee = plan.rentFeeSun != null ? `≈ ${fmt(plan.rentFeeSun)} TRX за аренду энергии (с баланса CatFee)` : `≈ ${fmt(plan.burnFeeSun)} TRX сжиганием`;
    return (
      <div>
        <Top title={rotating ? 'Сменить адрес' : 'Перенести средства'} back={() => { setStep('list'); navigate('wallets'); }} />
        {rotating ? (
          <div className="card">
            <div className="hint">Новый адрес №{nextIndex + 1} из той же сид-фразы</div>
            <p style={{ margin: '6px 0' }}>Адрес появится после подтверждения PIN-кодом: он вычисляется из ключа на телефоне.</p>
            <div className="hint">Резервная копия не меняется: ваша сид-фраза восстанавливает и новый, и все прежние адреса.</div>
          </div>
        ) : (
          <div className="card">
            <div className="hint">Со старого адреса №{mode.from.index + 1}</div>
            <Addr a={plan.from} />
            <div className="hint" style={{ marginTop: 6 }}>На текущий</div>
            <Addr a={plan.to} />
          </div>
        )}
        <div className="card">
          <h2 style={{ marginBottom: 8 }}>Что перенесётся</h2>
          <div className="between"><span>USDT</span><b>{fmt(plan.usdtRaw)} USDT</b></div>
          <div className="between"><span>TRX</span><b>{fmt(BigInt(plan.trxSun) - BigInt(plan.keepSun) < 0n ? 0n : BigInt(plan.trxSun) - BigInt(plan.keepSun))} TRX</b></div>
          {usdt > 0n && <div className="between" style={{ marginTop: 6 }}><span className="hint">Комиссия за USDT</span><span className="hint" style={{ textAlign: 'right' }}>{fee}</span></div>}
          {BigInt(plan.keepSun) > 0n && <p className="hint" style={{ marginTop: 6 }}>{fmt(plan.keepSun)} TRX останутся на старом адресе: на комиссию, если на него ещё придут платежи. Их можно забрать после закрытия приёма.</p>}
          {!plan.toActivated && rotating && <p className="hint" style={{ marginTop: 6 }}>Первый перевод TRX активирует новый адрес, сеть возьмёт за это ≈ 1,1 TRX.</p>}
        </div>
        {rotating && (
          <div className="card">
            <h2 style={{ marginBottom: 8 }}>Старый адрес на приёме</h2>
            <div className="chips">
              {RECEIVE_OPTIONS.map((d) => (
                <button key={d} className={mode.receiveDays === d ? 'on' : ''} onClick={() => setMode({ kind: 'rotate', receiveDays: d })}>{d} {daysWord(d)}</button>
              ))}
            </div>
            <p className="hint" style={{ marginTop: 8 }}>
              Пока старый адрес на приёме, бот сразу пишет о каждом платеже на него и предлагает перенести одним нажатием (подпись PIN-кодом или {bioLabel()}).
              Перенос не автоматический: ключ есть только на телефоне, у сервера его нет.
            </p>
          </div>
        )}
        {usdt === 0n && BigInt(plan.trxMoveSun) === 0n && !rotating && <Banner kind="info">На этом адресе нечего переносить.</Banner>}
        <div className="foot"><button disabled={!rotating && usdt === 0n && BigInt(plan.trxMoveSun) === 0n} onClick={() => { setPinErr(''); setStep('pin'); }}>
          {rotating ? 'Сменить и перенести' : 'Перенести'} · {bio ? bioLabel() : 'PIN'}
        </button></div>
      </div>
    );
  }

  return (
    <div>
      <Top title="Адреса кошелька" back="settings" />
      {err && <Banner kind="danger">{err}</Banner>}
      {!view && !err && <p className="hint">Загрузка…</p>}
      {active && (
        <div className="card">
          <div className="between"><h2>Текущий адрес №{active.index + 1}</h2><span className="tag">{days(Date.now() - active.createdAt)} {daysWord(days(Date.now() - active.createdAt))}</span></div>
          <div style={{ margin: '10px 0' }}><Addr a={active.address} /></div>
          <div className="between"><span className="hint">Баланс</span><span>{active.usdtRaw != null ? `${fmt(active.usdtRaw)} USDT · ${fmt(active.trxSun ?? '0')} TRX` : '—'}</span></div>
          {view?.rotateDue && <Banner kind="warn">Адрес используется дольше {view.rotateEveryDays} {daysWord(view.rotateEveryDays)}: по вашему плану его пора сменить.</Banner>}
          <button style={{ marginTop: 12 }} disabled={busy || !w.canSign} onClick={openRotate}>Сменить на новый адрес</button>
          {!w.canSign && <p className="hint" style={{ marginTop: 6 }}>Сменить адрес можно с телефона, где хранится ключ.</p>}
        </div>
      )}
      {view && (
        <div className="card">
          <h2 style={{ marginBottom: 8 }}>Напоминать о смене</h2>
          <div className="chips">
            {REMIND_OPTIONS.map((d) => (
              <button key={d} className={view.rotateEveryDays === d ? 'on' : ''} onClick={async () => {
                try { setView(await api.rotateSettings(d)); haptic('success'); } catch (e) { alertMsg((e as Error).message); }
              }}>{d ? `${d} ${daysWord(d)}` : 'Не напоминать'}</button>
            ))}
          </div>
          <p className="hint" style={{ marginTop: 8 }}>Бот напомнит, когда текущему адресу исполнится этот срок. Смена всегда только по вашей кнопке.</p>
        </div>
      )}
      {old.length > 0 && (
        <div className="card" style={{ paddingTop: 6, paddingBottom: 6 }}>
          <h2 style={{ padding: '6px 0' }}>Прежние адреса</h2>
          {old.map((x) => (
            <div key={x.address} className="item" style={{ display: 'flex', alignItems: 'flex-start' }}>
              <Avatar small name={String(x.index + 1)} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="between">
                  <span className="mono" style={{ fontSize: 14 }}>{short(x.address)}</span>
                  <span className="tag">{x.status === 'receiving' && x.receiveUntil ? `на приёме до ${date(x.receiveUntil)}` : 'закрыт'}</span>
                </div>
                <div className="hint">
                  {date(x.createdAt)}{x.archivedAt ? ` – ${date(x.archivedAt)}` : ''}
                  {x.usdtRaw != null ? ` · ${fmt(x.usdtRaw)} USDT · ${fmt(x.trxSun ?? '0')} TRX` : ''}
                </div>
                {hasLeftover(x) && w.canSign && (
                  <button className="secondary" style={{ marginTop: 8, minHeight: 44 }} disabled={busy} onClick={() => openSweep(x)}>Перенести на текущий</button>
                )}
                <button className="link" style={{ padding: 0 }} onClick={async () => { if (await copy(x.address)) alertMsg('Адрес скопирован'); }}>Копировать адрес</button>
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="hint">Все адреса получены из одной сид-фразы, история операций общая. Закрытый адрес бот проверяет раз в час: если на него всё же придут деньги, вы узнаете.</p>
    </div>
  );
}

function stageText(s: StageState) {
  return s === 'sign' ? 'выполняю…' : s === 'sent' ? 'жду подтверждения…' : s === 'confirmed' ? 'готово' : s === 'failed' ? 'ошибка' : s === 'skip' ? '' : 'ожидает';
}

/** После смены: отправить новый адрес выбранным собеседникам в Telegram. */
function NotifyPeers({ address, onClose }: { address: string; onClose: () => void }) {
  const peers = useRecentPeers();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sent, setSent] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const toggle = (p: Peer) => setPicked((s) => { const n = new Set(s); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n; });
  const send = async () => {
    setBusy(true);
    const ok = new Set(sent);
    for (const id of picked) {
      try { await api.tgSendAddress(id); ok.add(id); } catch (e) { alertMsg((e as Error).message); break; }
    }
    setSent(ok);
    setPicked(new Set());
    setBusy(false);
    haptic('success');
  };
  return (
    <div>
      <Top title="Сообщить новый адрес" back={onClose} />
      <div className="card"><div className="hint">Новый адрес</div><Addr a={address} />
        <button className="secondary" style={{ marginTop: 8 }} onClick={async () => { if (await copy(address)) alertMsg('Адрес скопирован'); }}>Копировать</button>
      </div>
      {peers && peers.length > 0 ? (
        <div className="card" style={{ paddingTop: 4, paddingBottom: 4 }}>
          {peers.map((p) => (
            <label key={p.id} className="check">
              <input type="checkbox" disabled={sent.has(p.id)} checked={picked.has(p.id) || sent.has(p.id)} onChange={() => toggle(p)} />
              <span style={{ flex: 1 }}>{p.name}{p.username ? <span className="hint"> @{p.username}</span> : null}</span>
              {sent.has(p.id) && <span className="hint">отправлено</span>}
            </label>
          ))}
        </div>
      ) : <p className="hint">Telegram не подключён: скопируйте адрес и отправьте сами.</p>}
      <p className="hint">Каждому уйдёт только адрес, без текста, от вашего имени.</p>
      {peers && peers.length > 0 && <button disabled={busy || picked.size === 0} onClick={send}>Отправить выбранным ({picked.size})</button>}
      <button className="link" onClick={onClose}>Готово</button>
    </div>
  );
}

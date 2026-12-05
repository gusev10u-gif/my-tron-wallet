import { useEffect, useState } from 'react';
import { api, type Balance, type Peer, type Tx } from '../lib/api';
import { fmt } from '../lib/money';
import { useWallet } from '../wallet-context';
import { Banner, navigate, Addr, alertMsg, confirmMsg } from '../ui';
import { TxItem } from './History';
import { PeerRow, useRecentPeers } from './People';
import { loadPendingRest } from './Send';

const ICONS = {
  send: 'M12 19V5M5 12l7-7 7 7',
  receive: 'M12 5v14M5 12l7 7 7-7',
  history: 'M4 6h16M4 12h16M4 18h10',
  lock: 'M7 11V7a5 5 0 0 1 10 0v4M5 11h14v10H5z',
};
const Icon = ({ d }: { d: string }) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);

export function Home() {
  const w = useWallet();
  const [bal, setBal] = useState<Balance | null>(null);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [err, setErr] = useState('');
  const [picked, setPicked] = useState<Peer | null>(null);
  const [sending, setSending] = useState(false);
  const { peers } = useRecentPeers();
  const address = w.localAddress ?? w.state.address ?? '';

  const load = () => {
    api.balance().then(setBal).catch((e) => setErr(e.message));
    api.transactions({ limit: 5 }).then(setTxs).catch(() => undefined);
  };
  // Новые платежи без комментария: сразу на экран комментариев.
  useEffect(() => {
    api.transactions({ uncommented: 1, limit: 1 }).then((r) => { if (r.length) navigate('comments'); }).catch(() => undefined);
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, []);

  const pending = loadPendingRest();
  const lowTrx = bal && Number(bal.trxSun) / 1e6 < w.state.trxLowThreshold;
  const mismatch = w.localAddress && w.state.address && w.localAddress !== w.state.address;

  const sendMyAddress = async (p: Peer) => {
    if (!(await confirmMsg(`Отправить ваш адрес USDT в чат с ${p.name}? Сообщение уйдёт от вашего имени.`))) return;
    setSending(true);
    try {
      await api.tgSendAddress(p.id);
      alertMsg(`Адрес отправлен: ${p.name}`);
      setPicked(null);
    } catch (e) {
      alertMsg((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div>
      <div className="topbar">
        <h1>Кошелёк</h1>
        <div className="row" style={{ flex: 'none', gap: 8 }}>
          {w.state.network === 'nile' && <span className="pill">ТЕСТ · NILE</span>}
          {w.canSign && <button className="link" aria-label="Заблокировать" onClick={w.lock}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d={ICONS.lock} /></svg></button>}
        </div>
      </div>
      {pending && (
        <Banner kind="warn">
          Тест ушёл, остаток ждёт вашего подтверждения.
          <button style={{ marginTop: 8 }} onClick={() => navigate('send?resume=1')}>Перейти к остатку</button>
        </Banner>
      )}
      {mismatch && <Banner kind="danger">Адрес на сервере (<Addr a={w.state.address!} />) не совпадает с адресом из ключа на телефоне.</Banner>}
      {!w.canSign && <Banner kind="warn">Здесь нет защищённого хранилища (например, Telegram Desktop): только просмотр. Отправка — с телефона.</Banner>}

      <div className="balance-card">
        <div className="between"><span className="small">Баланс USDT</span><span className="chip">TRC20</span></div>
        <div className="amount">{bal ? fmt(bal.usdtRaw) : '—'}</div>
        <div className="between small">
          <span className="mono" style={{ wordBreak: 'normal' }}>{address ? `${address.slice(0, 6)}…${address.slice(-8)}` : ''}</span>
          <span>{bal ? `${fmt(bal.trxSun, 0)} TRX газ · ≈${bal.transfersLeft}` : ''}</span>
        </div>
      </div>
      {lowTrx && <Banner kind="warn">TRX на комиссии мало. Пополните TRX на этот же адрес, иначе отправить USDT не получится.</Banner>}
      {bal && !bal.activated && <p className="hint">Адрес ещё не активирован: он активируется первым входящим переводом.</p>}
      {err && <Banner kind="danger">{err}</Banner>}

      <div className="actions">
        <button disabled={!w.canSign} onClick={() => navigate('send')}><Icon d={ICONS.send} />Отправить</button>
        <button onClick={() => navigate('receive')}><Icon d={ICONS.receive} />Получить</button>
        <button onClick={() => navigate('history')}><Icon d={ICONS.history} />История</button>
        <button onClick={() => navigate('history?export=1')}><Icon d="M12 3v12M7 10l5 5 5-5M5 21h14" />Экспорт</button>
      </div>

      {peers && peers.length > 0 && (
        <div className="card">
          <h2 style={{ marginBottom: 12 }}>Кому отправить</h2>
          <PeerRow peers={peers} selected={picked?.id} onPick={(p) => setPicked(picked?.id === p.id ? null : p)} />
          {picked && (
            <div className="row" style={{ marginTop: 12 }}>
              <button disabled={!w.canSign} onClick={() => navigate(`send?peer=${picked.id}&name=${encodeURIComponent(picked.name)}`)}>Перевести USDT</button>
              <button className="secondary" style={{ background: 'var(--bg)' }} disabled={sending} onClick={() => sendMyAddress(picked)}>Мой адрес</button>
            </div>
          )}
        </div>
      )}

      <div className="card" style={{ paddingTop: 6, paddingBottom: 6 }}>
        <div className="between" style={{ paddingTop: 6 }}><h2>Операции</h2><button className="link" onClick={() => navigate('history')}>Все</button></div>
        {txs.length ? txs.map((t) => <TxItem key={t.hash} t={t} />) : <p className="hint" style={{ padding: '8px 0 12px' }}>Операций пока нет.</p>}
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { api, type Balance, type Peer, type Tx, type WalletsView } from '../lib/api';
import { days, daysWord, hasLeftover } from './Wallets';
import { fmt } from '../lib/money';
import { useWallet } from '../wallet-context';
import { Banner, navigate, Addr, alertMsg, confirmMsg, copy } from '../ui';
import { TxItem } from './History';
import { PeerRow, useRecentPeers } from './People';
import { loadPendingRest } from './Send';
import { useTheme } from '../lib/theme';
import { rub, useRubRate } from '../lib/rate';

const ICONS = {
  send: 'M12 19V5M5 12l7-7 7 7',
  receive: 'M12 5v14M5 12l7 7 7-7',
  history: 'M4 6h16M4 12h16M4 18h10',
  contacts: 'M16 20v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 20v-1a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
  lock: 'M7 11V7a5 5 0 0 1 10 0v4M5 11h14v10H5z',
};
const Icon = ({ d }: { d: string }) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);

const plural = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? 'перевод' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'перевода' : 'переводов');

export function Home() {
  const w = useWallet();
  const [bal, setBal] = useState<Balance | null>(null);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [wallets, setWallets] = useState<WalletsView | null>(null);
  const [err, setErr] = useState('');
  const [picked, setPicked] = useState<Peer | null>(null);
  const [sending, setSending] = useState(false);
  const { peers } = useRecentPeers();
  const { theme, next: toggleTheme } = useTheme();
  const address = w.localAddress ?? w.state.address ?? '';
  const rate = useRubRate();
  const [hidden, setHidden] = useState(() => localStorage.getItem('hide_balance') === '1');
  const toggleHidden = () => { const v = !hidden; setHidden(v); localStorage.setItem('hide_balance', v ? '1' : '0'); };
  const whole = bal ? (BigInt(bal.usdtRaw) / 1_000_000n) * 1_000_000n : 0n;

  const load = () => {
    api.balance().then(setBal).catch((e) => setErr(e.message));
    api.transactions({ limit: 5 }).then(setTxs).catch(() => undefined);
    api.wallets().then(setWallets).catch(() => undefined);
  };
  // Новые платежи без комментария: сразу на экран комментариев.
  useEffect(() => {
    api.transactions({ uncommented: 1, limit: 1 }).then((r) => { if (r.length) navigate('comments'); }).catch(() => undefined);
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 20_000);
    // обновить сразу, когда приложение вернулось на экран
    const on = () => load();
    window.addEventListener('wallet:refresh', on);
    document.addEventListener('visibilitychange', on);
    return () => { clearInterval(t); window.removeEventListener('wallet:refresh', on); document.removeEventListener('visibilitychange', on); };
  }, []);

  const pending = loadPendingRest();
  const lowTrx = bal && Number(bal.trxSun) / 1e6 < w.state.trxLowThreshold;
  /** На балансе сервиса аренды осталось меньше чем на 3 перевода */
  const lowRent = !!bal && bal.rentBalanceSun != null && (bal.transfersLeftRent ?? 0) < 3;
  const activeWallet = wallets?.wallets.find((x) => x.status === 'active');
  const leftovers = wallets?.wallets.filter(hasLeftover) ?? [];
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
      <div className="hero">
        <div className="topbar" style={{ alignSelf: 'stretch' }}>
          <h1 style={{ fontSize: 18 }}>Кошелёк</h1>
          <div className="row" style={{ flex: 'none', gap: 8 }}>
            <button className="addr-pill" onClick={async () => { if (address && (await copy(address))) alertMsg('Адрес скопирован'); }}>{address ? `${address.slice(0, 4)}…${address.slice(-5)}` : '—'}</button>
            <button className="iconbtn eye" aria-label={hidden ? 'Показать баланс' : 'Скрыть баланс'} onClick={toggleHidden}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{hidden ? <path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A10 10 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 3.9M6.6 6.6C3.9 8.4 2 12 2 12s4 7 10 7a9.8 9.8 0 0 0 5.4-1.6" /> : <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />}</svg>
            </button>
            <button className="iconbtn" aria-label={theme === 'dark' ? 'Дневная тема' : 'Ночная тема'} onClick={toggleTheme}>{theme === 'dark' ? '☀️' : '🌙'}</button>
            {w.canSign && <button className="iconbtn" aria-label="Заблокировать" onClick={w.lock}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d={ICONS.lock} /></svg></button>}
          </div>
        </div>
        {w.state.network === 'nile' && <span className="pill" style={{ marginTop: 10 }}>ТЕСТ · NILE</span>}
        <span className="label">Баланс</span>
        <div className="amount" onClick={toggleHidden} style={{ cursor: 'pointer' }}>{!bal ? '—' : hidden ? '••••••' : fmt(whole)}</div>
        <span className="sub">USDT в сети TRON</span>
        {bal && rate != null && <span className="rub">{hidden ? '•••• ₽' : rub(whole, rate)}</span>}
        <div className="actions">
          <button disabled={!w.canSign} onClick={() => navigate('send')}><span className="circle"><Icon d={ICONS.send} /></span>Отправить</button>
          <button onClick={() => navigate('receive')}><span className="circle"><Icon d={ICONS.receive} /></span>Получить</button>
          <button onClick={() => navigate('history')}><span className="circle"><Icon d={ICONS.history} /></span>История</button>
          <button onClick={() => navigate('contacts')}><span className="circle"><Icon d={ICONS.contacts} /></span>Контакты</button>
          <button onClick={() => navigate('history?export=1')}><span className="circle"><Icon d="M12 3v12M7 10l5 5 5-5M5 21h14" /></span>Экспорт</button>
        </div>
      </div>
      {pending && (
        <Banner kind="warn">
          Тест ушёл, остаток ждёт вашего подтверждения.
          <button style={{ marginTop: 8 }} onClick={() => navigate('send?resume=1')}>Перейти к остатку</button>
        </Banner>
      )}
      {leftovers.map((x) => (
        <Banner key={x.address} kind="warn">
          На прежнем адресе №{x.index + 1} ({x.address.slice(0, 4)}…{x.address.slice(-5)}) есть {BigInt(x.usdtRaw ?? '0') > 0n ? `${fmt(x.usdtRaw ?? '0')} USDT` : `${fmt(x.trxSun ?? '0')} TRX`}.
          {w.canSign && <button style={{ marginTop: 8 }} onClick={() => navigate(`wallets?sweep=${x.address}`)}>Перенести на текущий адрес</button>}
        </Banner>
      ))}
      {wallets?.rotateDue && activeWallet && leftovers.length === 0 && (
        <Banner kind="info">
          Адресу {days(Date.now() - activeWallet.createdAt)} {daysWord(days(Date.now() - activeWallet.createdAt))}: по вашему плану пора сменить его на новый.
          <button style={{ marginTop: 8 }} onClick={() => navigate('wallets')}>Сменить адрес</button>
        </Banner>
      )}
      {!!bal?.undeliveredNotices && (
        <Banner kind="warn">
          Бот не может доставить уведомления в Telegram (в очереди: {bal.undeliveredNotices}). Операции в истории ниже верны. Напишите боту /test: если ответа нет, бот остановлен или заблокирован в Telegram.
        </Banner>
      )}
      {mismatch && <Banner kind="danger">Адрес на сервере (<Addr a={w.state.address!} />) не совпадает с адресом из ключа на телефоне.</Banner>}
      {!w.canSign && <Banner kind="warn">Здесь нет защищённого хранилища (например, Telegram Desktop): только просмотр. Отправка — с телефона.</Banner>}

      <div className="card" style={{ paddingTop: 6, paddingBottom: 6 }}>
        <div className="between" style={{ paddingTop: 6 }}><h2>Последние операции</h2><button className="link" onClick={() => navigate('history')}>Все</button></div>
        {txs.length ? txs.map((t) => <TxItem key={t.hash} t={t} hide={hidden} onOpen={(x) => navigate(`history?tx=${x.hash}`)} />) : <p className="hint" style={{ padding: '8px 0 12px' }}>Операций пока нет.</p>}
      </div>

      {bal && (
        <div className="card">
          <div className="between"><h2>TRX на комиссии</h2><b style={{ color: lowTrx ? 'var(--danger)' : undefined }}>{fmt(bal.trxSun)} TRX</b></div>
          <div className={`trx-meter${lowTrx ? ' low' : ''}`}><i style={{ width: `${Math.min(100, (bal.transfersLeftRent ?? bal.transfersLeft) / 20 * 100)}%` }} /></div>
          <p className="hint" style={{ marginTop: 8 }}>
            Хватит примерно на {bal.transfersLeft} {plural(bal.transfersLeft)} со сжиганием TRX
            . Перевод больше 10 000 USDT идёт с тестом, это 2 перевода.
          </p>
          {bal.rentFeeSun != null && (
            <p className="hint" style={{ marginTop: 6, color: lowRent ? 'var(--danger)' : undefined }}>
              Аренда энергии: ≈ {fmt(bal.rentFeeSun)} TRX за перевод
              {bal.rentBalanceSun != null ? `, на балансе CatFee ${fmt(bal.rentBalanceSun)} TRX, хватит на ${bal.transfersLeftRent} ${plural(bal.transfersLeftRent ?? 0)}` : ''}.
              {lowRent ? ' Пополните баланс CatFee, иначе комиссия пойдёт сжиганием TRX.' : ''}
            </p>
          )}
          {lowTrx && <p className="err" style={{ marginTop: 6 }}>TRX мало: пополните TRX на этот же адрес, иначе отправить USDT не получится. Бот тоже напомнит.</p>}
          {w.canSign && <button className="secondary" style={{ marginTop: 10 }} onClick={() => navigate('send-trx')}>Отправить TRX</button>}
        </div>
      )}
      {bal && !bal.activated && <p className="hint">Адрес ещё не активирован: он активируется первым входящим переводом.</p>}
      {err && <Banner kind="danger">{err}</Banner>}


      {peers && peers.length > 0 && (
        <div className="card">
          <h2 style={{ marginBottom: 12 }}>Недавние в Telegram</h2>
          <PeerRow peers={peers} selected={picked?.id} onPick={(p) => setPicked(picked?.id === p.id ? null : p)} />
          {picked && (
            <div className="row" style={{ marginTop: 12 }}>
              <button disabled={!w.canSign} onClick={() => navigate(`send?peer=${picked.id}&name=${encodeURIComponent(picked.name)}`)}>Перевести USDT</button>
              <button className="secondary" style={{ background: 'var(--surface2)' }} disabled={sending} onClick={() => sendMyAddress(picked)}>Мой адрес</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

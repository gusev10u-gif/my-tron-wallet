import { useEffect, useState } from 'react';
import { api, type Balance, type Tx } from '../lib/api';
import { fmt } from '../lib/money';
import { useWallet } from '../wallet-context';
import { Banner, navigate, Addr } from '../ui';
import { TxItem } from './History';

export function Home() {
  const w = useWallet();
  const [bal, setBal] = useState<Balance | null>(null);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [err, setErr] = useState('');
  const address = w.localAddress ?? w.state.address;

  const load = () => {
    api.balance().then(setBal).catch((e) => setErr(e.message));
    api.transactions({ limit: 5 }).then(setTxs).catch(() => undefined);
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, []);

  const lowTrx = bal && Number(bal.trxSun) / 1e6 < w.state.trxLowThreshold;
  const mismatch = w.localAddress && w.state.address && w.localAddress !== w.state.address;

  return (
    <div>
      <div className="between">
        <span className="hint">{w.state.network === 'nile' ? '🧪 Nile (тест)' : 'TRON'}</span>
        {w.canSign && <button className="link" onClick={w.lock}>🔒 Заблокировать</button>}
      </div>
      {mismatch && <Banner kind="danger">Адрес на сервере (<Addr a={w.state.address!} />) не совпадает с адресом из ключа на телефоне. Проверьте настройки.</Banner>}
      {!w.canSign && <Banner kind="warn">Здесь нет защищённого хранилища (например, Telegram Desktop): доступны только баланс и история. Отправка — с телефона.</Banner>}
      <div className="card">
        <div className="hint">Баланс</div>
        <div className="big">{bal ? fmt(bal.usdtRaw) : '—'} <span style={{ fontSize: 20 }}>USDT</span></div>
        <div className="hint" style={{ marginTop: 6 }}>
          ⛽ {bal ? fmt(bal.trxSun) : '—'} TRX на комиссии{bal ? ` · хватит примерно на ${bal.transfersLeft} перевод(ов)` : ''}
        </div>
        {lowTrx && <Banner kind="warn">TRX мало. Пополните TRX на этот же адрес, иначе отправить USDT не получится.</Banner>}
        {bal && !bal.activated && <p className="hint">Адрес ещё не активирован: он активируется первым входящим переводом.</p>}
      </div>
      {err && <Banner kind="danger">{err}</Banner>}
      <div className="row">
        <button onClick={() => navigate('receive')}>⬇️ Получить</button>
        <button disabled={!w.canSign} onClick={() => navigate('send')}>⬆️ Отправить</button>
      </div>
      <div className="between" style={{ marginTop: 18 }}>
        <h2 style={{ margin: 0 }}>Последние операции</h2>
        <button className="link" onClick={() => navigate('history')}>Все ›</button>
      </div>
      <div className="card">
        {txs.length ? txs.map((t) => <TxItem key={t.hash} t={t} />) : <p className="hint">Операций пока нет.</p>}
      </div>
      {address && <p className="hint" style={{ textAlign: 'center' }}><Addr a={address} /></p>}
    </div>
  );
}

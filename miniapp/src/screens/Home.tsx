import { useEffect, useState } from 'react';
import { api, type Balance, type Contact, type Tx, type WalletsView } from '../lib/api';
import { days, daysWord, hasLeftover } from './Wallets';
import { fmt, plural } from '../lib/money';
import { groupOps, needsNote } from '../lib/ops';
import { useWallet } from '../wallet-context';
import { Banner, IconBtn, Line, TabBar, alertMsg, copy, navigate } from '../ui';
import { Icon } from '../icons';
import { OpDays } from './Ops';
import { ContactRow, PeerRow, useRecentPeers } from './People';
import { loadPendingRest } from './Send';
import { haptic } from '../lib/telegram';
import { rub, useRubRate } from '../lib/rate';

const SHOWN = 4;

export function Home() {
  const w = useWallet();
  const [bal, setBal] = useState<Balance | null>(null);
  const [txs, setTxs] = useState<Tx[] | null>(null);
  const [noNote, setNoNote] = useState<Tx[]>([]);
  const [wallets, setWallets] = useState<WalletsView | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);
  const peers = useRecentPeers();
  const address = w.localAddress ?? w.state.address ?? '';
  const rate = useRubRate();
  const [hidden, setHidden] = useState(() => localStorage.getItem('hide_balance') === '1');
  const toggleHidden = () => { const v = !hidden; setHidden(v); localStorage.setItem('hide_balance', v ? '1' : '0'); };
  const whole = bal ? (BigInt(bal.usdtRaw) / 1_000_000n) * 1_000_000n : 0n;

  const load = () => {
    api.balance().then((b) => { setBal(b); setErr(''); }).catch((e) => setErr((e as Error).message));
    api.transactions({ limit: 30 }).then(setTxs).catch(() => undefined);
    api.transactions({ uncommented: 1, limit: 100 }).then(setNoNote).catch(() => undefined);
    api.wallets().then(setWallets).catch(() => undefined);
  };
  useEffect(() => {
    load();
    api.contacts().then(setContacts).catch(() => undefined);
    const t = setInterval(load, 20_000);
    // обновить сразу, когда приложение вернулось на экран
    const on = () => load();
    window.addEventListener('wallet:refresh', on);
    document.addEventListener('visibilitychange', on);
    return () => { clearInterval(t); window.removeEventListener('wallet:refresh', on); document.removeEventListener('visibilitychange', on); };
  }, []);

  const pending = loadPendingRest();
  const restRaw = pending?.stages.find((s) => s.state !== 'confirmed')?.amountRaw;
  const lowTrx = !!bal && Number(bal.trxSun) / 1e6 < w.state.trxLowThreshold;
  /** На балансе сервиса аренды осталось меньше чем на 3 перевода */
  const lowRent = !!bal && bal.rentBalanceSun != null && (bal.transfersLeftRent ?? 0) < 3;
  const active = wallets?.wallets.find((x) => x.status === 'active');
  const age = active ? days(Date.now() - active.createdAt) : 0;
  const leftovers = wallets?.wallets.filter(hasLeftover) ?? [];
  const mismatch = w.localAddress && w.state.address && w.localAddress !== w.state.address;

  const ops = groupOps(txs ?? []).filter((o) => !o.main.suspicious).slice(0, SHOWN);
  const waiting = groupOps(noNote).filter(needsNote);
  // Одна операция без комментария уже видна в списке ниже: отдельная строка нужна, только если их больше.
  const waitingHidden = waiting.some((o) => !ops.some((x) => x.key === o.key || x.test?.hash === o.key));

  return (
    <>
      <div>
        <div className="homebar">
          <button className="addrcopy" aria-label="Скопировать мой адрес" onClick={async () => { if (address && (await copy(address))) { haptic('success'); setCopied(true); setTimeout(() => setCopied(false), 1500); } }}>
            {copied ? 'Скопирован' : address ? `${address.slice(0, 4)}…${address.slice(-5)}` : '—'}<Icon name={copied ? 'check' : 'copy'} size={17} />
          </button>
          <div className="row" style={{ gap: 0 }}>
            <IconBtn icon={hidden ? 'eyeOff' : 'eye'} label={hidden ? 'Показать баланс' : 'Скрыть баланс'} onClick={toggleHidden} />
            {w.canSign && <IconBtn icon="lock" label="Заблокировать" onClick={w.lock} />}
          </div>
        </div>
        {w.state.network === 'nile' && <span className="pill">Тестовая сеть Nile</span>}
        <div className="sum">
          <button className={`num ${fmt(whole).length > 9 ? 'lg' : 'xl'}`} aria-label="Баланс" onClick={toggleHidden}>{!bal ? '—' : hidden ? '••••••' : fmt(whole)}</button>
          <span className="hint">USDT{bal && rate != null ? ` · ${hidden ? '•••• ₽' : rub(whole, rate)}` : ''}</span>
        </div>
        <div className="row">
          <button disabled={!w.canSign} onClick={() => navigate('send')}><Icon name="up" width={2.2} />Отправить</button>
          <button className="outline" onClick={() => navigate('receive')}><Icon name="down" width={2.2} />Получить</button>
        </div>
        {w.canSign && peers && (peers.length > 0
          ? <PeerRow peers={peers} onPick={(p) => navigate(`send?peer=${p.id}&name=${encodeURIComponent(p.name)}`)} />
          : contacts.length > 0 && <ContactRow contacts={contacts} onPick={(c) => navigate(`send?to=${c.address}`)} />)}

        {mismatch && <Banner kind="danger">Адрес на сервере ({w.state.address!.slice(0, 6)}…{w.state.address!.slice(-6)}) не совпадает с адресом из ключа на телефоне. Не принимайте платежи, пока не разберётесь.</Banner>}
        {!w.canSign && <Banner kind="warn">Здесь нет защищённого хранилища (например, Telegram Desktop): только просмотр. Отправка с телефона.</Banner>}
        {err && <Banner kind="danger">{err}</Banner>}

        <div className="list">
          {pending && restRaw && <Line onClick={() => navigate('send?resume=1')}><b>Остаток {fmt(restRaw)} USDT ждёт вашей кнопки</b></Line>}
          {(lowTrx || lowRent) && <FeeLine lowTrx={lowTrx} bal={bal!} />}
          {leftovers.map((x) => (
            <Line key={x.address} onClick={() => navigate(w.canSign ? `wallets?sweep=${x.address}` : 'wallets')}>
              На прежнем адресе №{x.index + 1} есть {BigInt(x.usdtRaw ?? '0') > 0n ? `${fmt(x.usdtRaw!)} USDT` : `${fmt(x.trxSun ?? '0')} TRX`}
            </Line>
          ))}
          {waitingHidden && <Line onClick={() => navigate('comments')}>Без комментария: {waiting.length} {plural(waiting.length, 'платёж', 'платежа', 'платежей')}</Line>}
          {wallets?.rotateDue && active && leftovers.length === 0 && <Line onClick={() => navigate('wallets')}>Адресу {age} {daysWord(age)}, пора сменить</Line>}
          {!!bal?.undeliveredNotices && (
            <Line kind="danger" onClick={() => alertMsg('Операции в кошельке верны, но сообщения бота не доходят. Напишите боту /test: если ответа нет, бот остановлен или заблокирован в Telegram.')}>Бот не может доставить уведомления: {bal.undeliveredNotices}</Line>
          )}
        </div>

        {txs && (ops.length ? <OpDays ops={ops} hide={hidden} onOpen={(o) => navigate(`history?tx=${o.key}&from=home`)} /> : <p className="hint center">Операций пока нет.</p>)}
        {bal && !bal.activated && <p className="hint center">Адрес активирует первый входящий перевод.</p>}
      </div>
      <TabBar on="" />
    </>
  );
}

function FeeLine({ lowTrx, bal }: { lowTrx: boolean; bal: Balance }) {
  return (
    <Line kind="danger" onClick={() => navigate('settings')}>
      {lowTrx ? `Мало TRX на комиссии: ${fmt(bal.trxSun)}. Пополните этот же адрес` : `Пополните CatFee: осталось ${fmt(bal.rentBalanceSun ?? 0)} TRX на аренду энергии`}
    </Line>
  );
}

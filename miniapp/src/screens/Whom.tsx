import { useEffect, useMemo, useState } from 'react';
import { api, type Contact, type Peer, type Suggestion } from '../lib/api';
import { findSimilar } from '../lib/poison';
import { filterPayees, freshSuggestion, mergePayees, type Payee } from '../lib/payees';
import { fmt, parseUsdt, shortAddr } from '../lib/money';
import { dayTitle } from '../lib/ops';
import { isTronAddress } from '../lib/wallet';
import { tg } from '../lib/telegram';
import { Avatar, Banner, IconBtn, Top, navigate } from '../ui';
import { Icon } from '../icons';
import { useRecentPeers } from './People';

export interface Picked { address: string; peer: Peer | null; suggestion?: Suggestion }

const ADDRESS = /T[1-9A-HJ-NP-Za-km-z]{33}/;
const amountText = (s: Suggestion) => { try { return s.amount ? fmt(parseUsdt(s.amount)) : ''; } catch { return ''; } };

/** Шаг 1: кому. Одно поле для имени и адреса, подсказка из переписки, контакты и последние чаты одним списком. */
export function Whom({ contacts, error, peer, setPeer, onPick }: { contacts: Contact[]; error: string; peer: Peer | null; setPeer: (p: Peer | null) => void; onPick: (p: Picked) => void }) {
  const peers = useRecentPeers();
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
  const [found, setFound] = useState<Record<string, Suggestion[]>>({});
  const [failed, setFailed] = useState<Record<string, string>>({});

  // Читаем чаты по одному: выбранный собеседник первым, остальные следом.
  useEffect(() => {
    if (!peers) return;
    let live = true;
    void (async () => {
      const order = [...peers].sort((a, b) => Number(b.id === peer?.id) - Number(a.id === peer?.id));
      if (peer && !peers.some((p) => p.id === peer.id)) order.unshift(peer);
      for (const p of order) {
        if (!live) return;
        try {
          const r = await api.tgSuggest(p.id);
          if (live) setFound((f) => ({ ...f, [p.id]: r }));
        } catch (e) {
          if (live) setFailed((f) => ({ ...f, [p.id]: (e as Error).message }));
        }
      }
    })();
    return () => { live = false; };
  }, [peers]);

  const typed = (v: string) => {
    setErr('');
    const m = v.match(ADDRESS)?.[0];
    if (m && isTronAddress(m)) { onPick({ address: m, peer }); return; }
    setQ(v);
    if (/^T\w{33,}$/.test(v.trim())) setErr('В адресе ошибка: проверьте, скопирован ли он целиком.');
  };
  const paste = async () => {
    try {
      const v = (await navigator.clipboard.readText()).trim();
      if (!ADDRESS.test(v)) { setErr('В буфере нет адреса TRON.'); return; }
      typed(v);
    } catch { setErr('Нет доступа к буферу. Вставьте адрес в поле долгим нажатием.'); }
  };
  const scan = () => tg?.showScanQrPopup?.({ text: 'Наведите на QR-код адреса' }, (text) => {
    const m = text.match(ADDRESS);
    if (!m) return false;
    typed(m[0]);
    return true;
  });

  const list = useMemo(() => filterPayees(mergePayees(contacts, peers ?? [], found), q), [contacts, peers, found, q]);
  const pickPayee = (p: Payee) => {
    setErr('');
    const own = p.peer ? found[p.peer.id] ?? [] : [];
    if (p.contact) { onPick({ address: p.contact.address, peer: p.peer ?? peer, suggestion: own.find((s) => s.address === p.contact!.address) }); return; }
    if (own.length === 1) { onPick({ address: own[0]!.address, peer: p.peer, suggestion: own[0] }); return; }
    setQ('');
    setPeer(p.peer);
  };

  /** Карточка сверху: выбранный собеседник или самая свежая подсказка из переписки. */
  const fresh = peer ? null : freshSuggestion(peers ?? [], found, contacts);
  const cards = q ? [] : peer ? (found[peer.id] ?? []).map((s) => ({ peer, s })) : fresh ? [fresh] : [];

  return (
    <div>
      <Top title="Кому" back={() => (peer ? setPeer(null) : navigate(''))} right={tg?.showScanQrPopup && <IconBtn icon="qr" label="Сканировать QR-код" size={22} onClick={scan} />} />
      <div className="search">
        <Icon name="search" />
        <input value={q} aria-label="Имя или адрес" placeholder="Имя или адрес" autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => typed(e.target.value)} />
        {q ? <IconBtn icon="close" label="Очистить" onClick={() => { setQ(''); setErr(''); }} /> : <button className="link" style={{ padding: '8px 10px' }} onClick={paste}>Вставить</button>}
      </div>
      {(err || error) && <p className="err">{err || error}</p>}

      {peer && !q && (found[peer.id] || failed[peer.id]
        ? cards.length === 0 && <Banner kind="warn"><b>{peer.name}</b>: в последних сообщениях адреса нет. Вставьте адрес или выберите его из контактов ниже.{failed[peer.id] ? ` (${failed[peer.id]})` : ''}</Banner>
        : <p className="hint">Ищу адрес в переписке с {peer.name}…</p>)}
      {cards.length > 0 && <div className="day">Из переписки в Telegram</div>}
      {cards.map(({ peer: p, s }) => <SuggestionCard key={s.address + s.messageId} peer={p} s={s} contacts={contacts} onPick={() => onPick({ address: s.address, peer: p, suggestion: s })} />)}

      {list.length > 0 && <div className="day">{peer && !q ? 'Контакты' : 'Контакты и последние чаты'}</div>}
      <div className="list" style={{ marginTop: -6 }}>
        {list.filter((p) => !peer || q || p.contact).map((p) => <PayeeRow key={p.key} p={p} found={p.peer ? found[p.peer.id] : undefined} contacts={contacts} onPick={() => pickPayee(p)} />)}
      </div>
      {q && list.length === 0 && !err && <p className="hint center">Никого не нашёл. Адрес можно вставить целиком.</p>}
    </div>
  );
}

function SuggestionCard({ peer, s, contacts, onPick }: { peer: Peer; s: Suggestion; contacts: Contact[]; onPick: () => void }) {
  const c = contacts.find((x) => x.address === s.address);
  const sim = findSimilar(s.address, contacts);
  const sum = amountText(s);
  return (
    <div className="card">
      <div className="between">
        <Avatar name={peer.name} trusted={c?.trusted} />
        <span className="grow"><b>{peer.name}</b><br /><span className={sim ? 'err' : 'hint'}>{sim ? `Адрес похож на «${sim.name}»` : `${dayTitle(s.date)}, ${sum ? 'адрес и сумма' : 'адрес'} из чата${c && c.name.split(' ')[0] !== peer.name.split(' ')[0] ? ` · ${c.name}` : ''}`}</span></span>
      </div>
      <div className="between" style={{ marginTop: 14 }}>
        <span>{sum && <span style={{ fontSize: 26, fontWeight: 300, display: 'block', letterSpacing: '-.5px' }}>{sum} <span style={{ fontSize: 15 }}>USDT</span></span>}<span className="hint mono">{shortAddr(s.address)}</span></span>
        <button className={`small${sim ? ' secondary' : ''}`} onClick={onPick}>{sim ? 'Сверить' : 'Выбрать'}</button>
      </div>
      {!s.sentBefore && !sim && !c && <p className="hint" style={{ marginTop: 8 }}>На этот адрес вы ещё не отправляли.</p>}
    </div>
  );
}

function PayeeRow({ p, found, contacts, onPick }: { p: Payee; found?: Suggestion[]; contacts: Contact[]; onPick: () => void }) {
  const last = found?.[0];
  const sim = !p.contact && last ? findSimilar(last.address, contacts) : null;
  const sum = last ? amountText(last) : '';
  const sub = p.contact
    ? [p.contact.label, p.contact.trusted ? 'проверенный' : shortAddr(p.contact.address)].filter(Boolean).join(' · ')
    : sim ? `Адрес похож на «${sim.name}»`
    : last ? (found!.length > 1 ? `Адресов в чате: ${found!.length}` : `Адрес из чата${sum ? `, ${sum} USDT` : ''}`)
    : found ? 'Адреса в чате нет' : 'Чат в Telegram';
  return (
    <button className="item" onClick={onPick}>
      <Avatar small name={p.name} trusted={p.contact?.trusted} />
      <span className="grow"><b>{p.name}</b><span className={`sub${sim ? ' red' : ''}`}>{sub}</span></span>
      <Icon name="right" size={18} />
    </button>
  );
}

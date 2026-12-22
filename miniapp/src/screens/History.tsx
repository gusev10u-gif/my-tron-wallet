import { useEffect, useMemo, useState } from 'react';
import { api, type Tx } from '../lib/api';
import { fmt, shortAddr } from '../lib/money';
import { categories, groupOps, opHashes, periods, totals, type Op } from '../lib/ops';
import { useWallet } from '../wallet-context';
import { Addr, Banner, IconBtn, Option, Row, Sheet, TabBar, Top, alertMsg, copy, hashQuery, navigate } from '../ui';
import { Icon } from '../icons';
import { CategoryChips, OpDays } from './Ops';
import { ExportSheet } from './Export';
import { haptic, tg } from '../lib/telegram';

function OpDetails({ o, cats, onClose, onSaved }: { o: Op; cats: string[]; onClose: () => void; onSaved: (txs: Tx[]) => void }) {
  const w = useWallet();
  const t = o.main;
  const [label, setLabel] = useState(t.label ?? '');
  const [category, setCategory] = useState(t.category ?? '');
  const [note, setNote] = useState(t.note ?? '');
  const [contactName, setContactName] = useState('');
  const [contactSaved, setContactSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const chips = category && !cats.includes(category) ? [category, ...cats] : cats;
  const save = async () => {
    setBusy(true);
    try {
      const body = { label: label.trim() || null, category: category.trim() || null, note: note.trim() || category.trim() || null };
      const saved: Tx[] = [];
      for (const h of opHashes(o)) saved.push(await api.updateTx(h, body));
      haptic('success');
      onSaved(saved);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const sign = t.internal ? '' : t.direction === 'in' ? '+' : '−';
  return (
    <div>
      <Top title={t.internal ? 'Перенос между своими' : t.direction === 'in' ? 'Получено' : 'Отправлено'} back={onClose} />
      <div className="sum">
        <span className={`num lg${t.direction === 'in' && !t.internal ? ' in' : ''}`}>{sign}{fmt(o.amountRaw)} <small>USDT</small></span>
        <span className="hint">{new Date(t.time).toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
        {o.test && <span className="hint">Тест {fmt(o.test.amountRaw)} и остаток {fmt(t.amountRaw)}</span>}
      </div>
      {t.suspicious && <Banner kind="danger">Адрес похож на ваш или знакомый: начало и конец совпадают, середина другая. Так подменяют адреса. Не копируйте его из истории.</Banner>}
      {t.internal && t.wallet && <p className="hint">Со старого адреса {shortAddr(t.wallet)} на новый. Это не доход и не расход, в итоги не входит.</p>}
      <div className="card">
        <div className="between" style={{ marginBottom: 10 }}>
          <span className="hint">{t.internal ? 'Новый адрес' : t.direction === 'in' ? 'Отправитель' : 'Получатель'}</span>
          {t.contactName && <b>{t.contactName}</b>}
        </div>
        <Addr a={t.counterparty} />
      </div>
      <div className="group">
        <Row title="Статус" value={t.status === 'confirmed' ? 'подтверждено' : t.status === 'pending' ? 'ждёт подтверждения' : `не прошёл${t.failReason ? ': ' + t.failReason : ''}`} />
        {t.feeSun != null && <Row title="Комиссия сети" value={`${fmt((t.feeSun ?? 0) + (o.test?.feeSun ?? 0))} TRX`} />}
        <Row title="Открыть в Tronscan" onClick={() => tg?.openLink(w.state.explorerTx + t.hash)} />
        {o.test && <Row title="Тест в Tronscan" onClick={() => tg?.openLink(w.state.explorerTx + o.test!.hash)} />}
        {!t.suspicious && <Row title="Скопировать адрес" onClick={async () => { if (await copy(t.counterparty)) alertMsg('Адрес скопирован'); }} />}
      </div>
      {t.tgSource && (
        <div className="card">
          <div className="hint">Адрес взят из Telegram</div>
          <p style={{ margin: '4px 0' }}><b>{t.tgSource.peerName}</b> · {t.tgSource.fromMe ? 'ваше сообщение' : 'сообщение'} {new Date(t.tgSource.date).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}</p>
          <p className="hint" style={{ margin: '0 0 10px' }}>«{t.tgSource.snippet}»</p>
          <button className="secondary" onClick={async () => {
            try {
              await api.tgForwardSource(t.hash);
              alertMsg('Сообщение переслано в «Избранное». Откройте его и нажмите стрелку рядом с сообщением, чтобы перейти к нему в чате.');
            } catch (e) { alertMsg((e as Error).message); }
          }}>Переслать в «Избранное»</button>
          {t.tgSource.username && <button className="link" onClick={() => tg?.openTelegramLink(`https://t.me/${t.tgSource!.username}`)}>Открыть чат с {t.tgSource.peerName}</button>}
        </div>
      )}
      <b style={{ marginTop: 6 }}>За что платёж</b>
      <CategoryChips list={chips} value={category} onPick={setCategory} />
      <textarea value={note} maxLength={200} rows={2} aria-label="Комментарий" placeholder="Комментарий словами" onChange={(e) => setNote(e.target.value)} />
      <label>Метка для этого перевода</label>
      <input value={label} maxLength={64} placeholder="Биржа, Поставщик…" onChange={(e) => setLabel(e.target.value)} />
      {!t.suspicious && !t.contactName && !t.internal && (contactSaved ? <p className="hint">Контакт сохранён.</p> : (
        <>
          <label>Добавить адрес в контакты</label>
          <div className="row">
            <input value={contactName} maxLength={64} placeholder="Имя" onChange={(e) => setContactName(e.target.value)} />
            <button className="secondary small" disabled={!contactName.trim()} onClick={async () => { try { await api.addContact(t.counterparty, contactName.trim()); setContactSaved(true); } catch (e) { setErr((e as Error).message); } }}>Добавить</button>
          </div>
        </>
      ))}
      {err && <Banner kind="danger">{err}</Banner>}
      <div className="foot"><button disabled={busy} onClick={save}>Сохранить</button></div>
    </div>
  );
}

const PAGE = 500;
/** Все операции периода: сервер отдаёт не больше 500 за раз, а итоги должны быть полными. */
async function loadAll(q: Record<string, string | number | undefined>): Promise<Tx[]> {
  const out: Tx[] = [];
  for (let offset = 0; offset < PAGE * 20; offset += PAGE) {
    const part = await api.transactions({ ...q, limit: PAGE, offset });
    out.push(...part);
    if (part.length < PAGE) break;
  }
  return out;
}

export function History() {
  const list = useMemo(() => periods(), []);
  const [period, setPeriod] = useState(list[0]!);
  const [dir, setDir] = useState<'' | 'in' | 'out'>('');
  const [q, setQ] = useState('');
  const [txs, setTxs] = useState<Tx[] | null>(null);
  const [recent, setRecent] = useState<Tx[]>([]);
  const [open, setOpen] = useState<Op | null>(null);
  const [fromHome, setFromHome] = useState(false);
  const [sheet, setSheet] = useState<'' | 'period' | 'export'>('');
  const [err, setErr] = useState('');
  const query = q.trim();

  // Поиск идёт по всей истории, а не по выбранному месяцу.
  const fetchTxs = () => loadAll(query ? { q: query } : { from: period.from, to: period.to });
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      fetchTxs().then((r) => { if (live) { setTxs(r); setErr(''); } }).catch((e) => { if (live) setErr((e as Error).message); });
    }, query ? 250 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [query, period]);

  // history?tx=<hash> открывает операцию сразу: с главного экрана или из сообщения бота.
  const wanted = hashQuery().get('tx');
  useEffect(() => {
    api.transactions({ limit: 200 }).then((r) => {
      setRecent(r);
      if (!wanted) return;
      const find = (x: Tx[]) => groupOps(x).find((o) => opHashes(o).includes(wanted));
      const o = find(r);
      if (o) setOpen(o);
      else void api.transactions({ q: wanted, limit: 1 }).then((x) => { const f = find(x); if (f) setOpen(f); }).catch(() => undefined);
    }).catch(() => undefined);
    if (wanted) { setFromHome(hashQuery().get('from') === 'home'); navigate('history'); }
  }, []);

  const close = () => { if (fromHome) { navigate(''); return; } setOpen(null); };
  if (open) return <OpDetails key={open.key} o={open} cats={categories(recent)} onClose={close} onSaved={() => { if (!fromHome) void fetchTxs().then(setTxs).catch(() => undefined); close(); }} />;

  const shown = (txs ?? []).filter((t) => !dir || t.direction === dir);
  const sum = totals(txs ?? []);
  const ops = groupOps(shown);

  return (
    <>
      <div>
        <Top title="История" back={null} right={<IconBtn icon="share" label="Выгрузить историю" size={22} onClick={() => setSheet('export')} />} />
        <div className="search"><Icon name="search" /><input value={q} aria-label="Поиск" placeholder="Имя, адрес, комментарий" onChange={(e) => setQ(e.target.value)} />{q && <IconBtn icon="close" label="Очистить" onClick={() => setQ('')} />}</div>
        <div className="between">
          {query ? <h1>Найдено</h1> : <button className="monthbtn" onClick={() => setSheet('period')}>{period.title}<Icon name="chevronDown" /></button>}
          <b className="nowrap" style={{ textAlign: 'right' }}><span className="in">+{fmt(sum.inRaw)}</span>&nbsp; −{fmt(sum.outRaw)}</b>
        </div>
        <div className="seg">
          {(['', 'in', 'out'] as const).map((d) => <button key={d} className={dir === d ? 'on' : ''} onClick={() => setDir(d)}>{d === '' ? 'Все' : d === 'in' ? 'Входящие' : 'Исходящие'}</button>)}
        </div>
        {err && <Banner kind="danger">{err}</Banner>}
        {txs && (ops.length ? <OpDays ops={ops} onOpen={setOpen} /> : <p className="hint center" style={{ marginTop: 24 }}>{query ? 'Ничего не найдено.' : 'За этот период операций нет.'}</p>)}
        {sheet === 'period' && (
          <Sheet title="Период" onClose={() => setSheet('')}>
            {list.map((p) => <Option key={p.id} title={p.title} on={p.id === period.id} onClick={() => { setTxs(null); setPeriod(p); setSheet(''); }} />)}
          </Sheet>
        )}
        {sheet === 'export' && <ExportSheet onClose={() => setSheet('')} />}
      </div>
      <TabBar on="history" />
    </>
  );
}

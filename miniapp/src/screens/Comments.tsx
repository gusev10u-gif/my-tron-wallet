import { useEffect, useState } from 'react';
import { api, type Tx } from '../lib/api';
import { fmt, shortAddr } from '../lib/money';
import { categories, groupOps, needsNote, opHashes, type Op } from '../lib/ops';
import { Banner, Top, navigate } from '../ui';
import { CategoryChips } from './Ops';
import { haptic } from '../lib/telegram';

function CommentCard({ o, cats, onSaved }: { o: Op; cats: string[]; onSaved: () => void }) {
  const t = o.main;
  const [category, setCategory] = useState(t.category ?? '');
  const [note, setNote] = useState(t.note ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    setBusy(true);
    try {
      for (const h of opHashes(o)) await api.updateTx(h, { category: category || null, note: note.trim() || category });
      haptic('success');
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="between">
        <span className="grow"><b>{t.contactName ?? t.label ?? shortAddr(t.counterparty)}</b><br /><span className="hint">{new Date(t.time).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}{o.test ? ' · тест и остаток' : ''}</span></span>
        <b className={`nowrap${t.direction === 'in' ? ' in' : ''}`}>{t.direction === 'in' ? '+' : '−'}{fmt(o.amountRaw)}</b>
      </div>
      <CategoryChips list={cats} value={category} onPick={setCategory} />
      <input maxLength={200} aria-label="Комментарий" placeholder="Уточнить словами" value={note} onChange={(e) => setNote(e.target.value)} />
      {err && <p className="err">{err}</p>}
      <button className="secondary" disabled={busy || (!note.trim() && !category)} onClick={save}>Сохранить</button>
    </div>
  );
}

/** Платежи без комментария. Экран открывается по строке-напоминанию на главном и вход в кошелёк не блокирует. */
export function Comments() {
  const [list, setList] = useState<Tx[] | null>(null);
  const [cats, setCats] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const load = () => api.transactions({ uncommented: 1, limit: 100 }).then((r) => { setList(r); setErr(''); }).catch((e) => setErr((e as Error).message));
  useEffect(() => {
    void load();
    api.transactions({ limit: 200 }).then((r) => setCats(categories(r))).catch(() => setCats(categories([])));
  }, []);
  const ops = groupOps(list ?? []).filter(needsNote);
  useEffect(() => {
    if (list && ops.length === 0) navigate('');
  }, [list]);
  return (
    <div>
      <Top title="Без комментария" />
      {err && <Banner kind="danger">{err}<button className="secondary" onClick={load}>Повторить</button></Banner>}
      {!list && !err && <p className="hint center">Загрузка…</p>}
      {ops.map((o) => <CommentCard key={o.key} o={o} cats={cats} onSaved={load} />)}
      {ops.length > 0 && <p className="hint">Комментарии хранятся на вашем сервере и попадают в выгрузку Excel и CSV.</p>}
    </div>
  );
}

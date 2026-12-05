import { useEffect, useState } from 'react';
import { api, type Tx } from '../lib/api';
import { useWallet } from '../wallet-context';
import { Addr, Banner, Top, navigate } from '../ui';
import { haptic } from '../lib/telegram';

/** Платежи без комментария. Пока есть хотя бы один, кошелёк открывается на этом экране. */
export function useUncommented() {
  const [list, setList] = useState<Tx[] | null>(null);
  const [err, setErr] = useState('');
  const load = () => api.transactions({ uncommented: 1, limit: 100 }).then((r) => { setList(r); setErr(''); }).catch((e) => setErr((e as Error).message));
  useEffect(() => { void load(); }, []);
  return { list, err, reload: load };
}

export function CommentBox({ tx, onSaved }: { tx: Tx; onSaved: () => void }) {
  const [text, setText] = useState(tx.note ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    setBusy(true);
    try {
      await api.updateTx(tx.hash, { note: text.trim() });
      haptic('success');
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <div className="between">
        <b>{tx.direction === 'in' ? 'Входящий' : 'Исходящий'}</b>
        <b style={tx.direction === 'in' ? { color: 'var(--ok)' } : undefined}>{tx.direction === 'in' ? '+' : '−'}{tx.amount} USDT</b>
      </div>
      <div className="hint" style={{ margin: '4px 0 8px' }}>
        {new Date(tx.time).toLocaleString('ru-RU')} · {tx.direction === 'in' ? 'от ' : 'кому '}{tx.contactName ?? <Addr a={tx.counterparty} />}
        {tx.status === 'pending' ? ' · ждёт подтверждения' : ''}
      </div>
      <textarea rows={2} style={{ marginBottom: 8 }} maxLength={200} placeholder="Комментарий: за что, от кого…" value={text} onChange={(e) => setText(e.target.value)} />
      {err && <Banner kind="danger">{err}</Banner>}
      <button disabled={busy || !text.trim()} onClick={save}>Сохранить</button>
    </div>
  );
}

export function Comments() {
  const w = useWallet();
  const { list, err, reload } = useUncommented();
  useEffect(() => {
    if (list && list.length === 0) navigate('');
  }, [list]);
  if (err) return <div><Top title="Комментарии" /><Banner kind="danger">{err}</Banner><button onClick={reload}>Повторить</button></div>;
  if (!list) return <div className="status"><p className="hint">Загрузка…</p></div>;
  return (
    <div>
      <Top title="Комментарии к платежам" back={null} />
      <Banner kind="info">Добавьте комментарий к каждому новому платежу ({list.length}). Без этого кошелёк дальше не откроется.</Banner>
      {list.map((t) => <CommentBox key={t.hash} tx={t} onSaved={reload} />)}
      <p className="hint">Комментарии хранятся на вашем сервере и попадают в выгрузку CSV/xlsx.{w.state.network === 'nile' ? ' Сейчас тестовая сеть.' : ''}</p>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { api, type Tx } from '../lib/api';
import { fmt } from '../lib/money';
import { useWallet } from '../wallet-context';
import { Addr, Banner, Top, alertMsg, hashQuery, navigate } from '../ui';
import { tg } from '../lib/telegram';

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-6)}`;

export function TxItem({ t, onOpen, hide }: { t: Tx; onOpen?: (t: Tx) => void; hide?: boolean }) {
  const d = new Date(t.time);
  return (
    <div className={`tx${t.suspicious ? ' suspicious' : ''}`} onClick={() => onOpen?.(t)} style={{ cursor: onOpen ? 'pointer' : 'default', alignItems: 'center' }}>
      <span className="txicon">{t.internal ? '⇄' : t.direction === 'in' ? '↓' : '↑'}</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div>{t.internal ? 'Перенос на новый адрес' : t.contactName ?? t.label ?? short(t.counterparty)}{t.status === 'pending' ? ' ⏳' : t.status === 'failed' ? ' ❌' : ''}</div>
        <div className="hint">
          {d.toLocaleDateString('ru-RU')} {d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}
          {t.category ? ` · ${t.category}` : ''}
          {t.suspicious ? ' · ⚠️ возможна подмена адреса' : ''}
        </div>
      </div>
      <div className={`amt ${t.internal ? '' : t.direction}`} style={{ whiteSpace: 'nowrap', fontWeight: 600, color: t.internal ? 'var(--hint)' : undefined }}>
        {t.internal ? '' : t.direction === 'in' ? '+' : '−'}{hide ? '•••' : fmt(t.amountRaw)}
      </div>
    </div>
  );
}

function TxDetails({ t, onClose, onSaved }: { t: Tx; onClose: () => void; onSaved: (t: Tx) => void }) {
  const w = useWallet();
  const [label, setLabel] = useState(t.label ?? '');
  const [category, setCategory] = useState(t.category ?? '');
  const [note, setNote] = useState(t.note ?? '');
  const [contactName, setContactName] = useState('');
  const save = async () => {
    const u = await api.updateTx(t.hash, { label: label || null, category: category || null, note: note || null });
    onSaved(u);
  };
  return (
    <div>
      <Top title={t.internal ? 'Перенос между своими' : t.direction === 'in' ? 'Получено' : 'Отправлено'} back={null} />
      {t.suspicious && <Banner kind="danger">Перевод с адреса, похожего на ваш или знакомый: начало и конец совпадают, середина другая. Это частый приём подмены адреса: не копируйте этот адрес из истории.</Banner>}
      <div className="card">
        <div className="big">{t.internal ? '' : t.direction === 'in' ? '+' : '−'}{fmt(t.amountRaw)} USDT</div>
        {t.internal && t.wallet && <p className="hint">Со старого адреса {short(t.wallet)} на новый. Это не доход и не расход: в итоги не входит.</p>}
        <p className="hint">{new Date(t.time).toLocaleString('ru-RU')}</p>
        <div className="hint">{t.internal ? 'Новый адрес' : t.direction === 'in' ? 'Отправитель' : 'Получатель'}</div>
        <p><Addr a={t.counterparty} /></p>
        {t.feeSun != null && <div className="between"><span className="hint">Комиссия</span><span>{fmt(t.feeSun)} TRX</span></div>}
        {t.energyUsed != null && <div className="between"><span className="hint">Энергия</span><span>{t.energyUsed.toLocaleString('ru-RU')}</span></div>}
        <div className="between"><span className="hint">Статус</span><span>{t.status === 'confirmed' ? 'подтверждено' : t.status === 'pending' ? 'отправлено' : `ошибка${t.failReason ? ': ' + t.failReason : ''}`}</span></div>
        <button className="link" onClick={() => tg?.openLink(w.state.explorerTx + t.hash)}>Открыть в Tronscan ›</button>
      </div>
      {t.tgSource && (
        <div className="card">
          <div className="hint">Адрес взят из Telegram</div>
          <p style={{ margin: '4px 0' }}><b>{t.tgSource.peerName}</b> · {t.tgSource.fromMe ? 'вы писали' : 'писал(а)'} {new Date(t.tgSource.date).toLocaleString('ru-RU')}</p>
          <p className="hint" style={{ margin: '0 0 8px' }}>«{t.tgSource.snippet}»</p>
          <button className="secondary" onClick={async () => {
            try {
              await api.tgForwardSource(t.hash);
              alertMsg('Сообщение переслано в «Избранное». Откройте его и нажмите стрелку рядом с сообщением, чтобы перейти к нему в чате.');
            } catch (e) { alertMsg((e as Error).message); }
          }}>Переслать сообщение в «Избранное»</button>
          {t.tgSource.username && <button className="link" onClick={() => tg?.openTelegramLink(`https://t.me/${t.tgSource!.username}`)}>Открыть чат с {t.tgSource.peerName} ›</button>}
        </div>
      )}
      <label>Метка контрагента</label>
      <input value={label} maxLength={64} placeholder="Биржа, Поставщик…" onChange={(e) => setLabel(e.target.value)} />
      <label>Категория</label>
      <input value={category} maxLength={64} placeholder="Оплата услуг…" onChange={(e) => setCategory(e.target.value)} />
      <label>Комментарий</label>
      <textarea value={note} maxLength={200} rows={2} onChange={(e) => setNote(e.target.value)} />
      <p />
      <button onClick={save}>Сохранить</button>
      {!t.suspicious && !t.contactName && (
        <>
          <label>Добавить адрес в контакты</label>
          <div className="row">
            <input style={{ flex: 3 }} value={contactName} placeholder="Имя" onChange={(e) => setContactName(e.target.value)} />
            <button className="secondary" style={{ flex: 1 }} disabled={!contactName} onClick={async () => { await api.addContact(t.counterparty, contactName); alertMsg('Контакт сохранён'); }}>OK</button>
          </div>
        </>
      )}
      <button className="link" onClick={onClose}>‹ К истории</button>
    </div>
  );
}

export function History() {
  const [dir, setDir] = useState<'' | 'in' | 'out'>('');
  const [q, setQ] = useState('');
  const [period, setPeriod] = useState<'all' | 'month' | 'year'>('all');
  const [txs, setTxs] = useState<Tx[]>([]);
  const [open, setOpen] = useState<Tx | null>(null);

  useEffect(() => {
    const now = new Date();
    const from = period === 'month' ? Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) : period === 'year' ? Date.UTC(now.getUTCFullYear(), 0, 1) : undefined;
    const t = setTimeout(() => api.transactions({ direction: dir || undefined, q: q || undefined, from, limit: 500 }).then(setTxs).catch(() => undefined), 250);
    return () => clearTimeout(t);
  }, [dir, q, period]);

  // Переход с главного экрана: history?tx=<hash> сразу открывает операцию.
  const wanted = hashQuery().get('tx');
  useEffect(() => {
    if (!wanted || open) return;
    const t = txs.find((x) => x.hash === wanted);
    if (t) { setOpen(t); navigate('history'); }
  }, [wanted, txs]);

  if (open) return <TxDetails t={open} onClose={() => setOpen(null)} onSaved={(u) => { setTxs(txs.map((x) => (x.hash === u.hash ? u : x))); setOpen(null); }} />;

  let inSum = 0n, outSum = 0n;
  for (const t of txs) if (t.status !== 'failed' && !t.suspicious && !t.internal) (t.direction === 'in' ? (inSum += BigInt(t.amountRaw)) : (outSum += BigInt(t.amountRaw)));

  const exportToChat = async (format: 'csv' | 'xlsx') => {
    try {
      await api.exportToChat(format, period);
      alertMsg('Файл отправлен в чат с ботом');
    } catch (e) {
      alertMsg((e as Error).message);
    }
  };

  return (
    <div>
      <Top title="История" />
      <input placeholder="Поиск: адрес, метка, комментарий" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="tabs">
        {(['', 'in', 'out'] as const).map((d) => <button key={d} className={dir === d ? 'on' : ''} onClick={() => setDir(d)}>{d === '' ? 'Все' : d === 'in' ? 'Входящие' : 'Исходящие'}</button>)}
      </div>
      <div className="tabs">
        {(['month', 'year', 'all'] as const).map((p) => <button key={p} className={period === p ? 'on' : ''} onClick={() => setPeriod(p)}>{p === 'month' ? 'Месяц' : p === 'year' ? 'Год' : 'Всё время'}</button>)}
      </div>
      <div className="card between">
        <span>Получено <b>+{fmt(inSum)}</b></span>
        <span>Отправлено <b>−{fmt(outSum)}</b></span>
      </div>
      <div className="card">{txs.length ? txs.map((t) => <TxItem key={t.hash} t={t} onOpen={setOpen} />) : <p className="hint">Ничего не найдено.</p>}</div>
      <div className="row">
        <button className="secondary" onClick={() => exportToChat('csv')}>CSV в чат</button>
        <button className="secondary" onClick={() => exportToChat('xlsx')}>Excel в чат</button>
      </div>
    </div>
  );
}

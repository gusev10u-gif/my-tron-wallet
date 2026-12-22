import { useState } from 'react';
import { api } from '../lib/api';
import { Sheet, alertMsg } from '../ui';

const PERIODS = [['month', 'Этот месяц'], ['year', 'Этот год'], ['all', 'Всё время']] as const;

/** Выгрузка истории. Файл приходит в чат с ботом: скачивание внутри Telegram ненадёжно. */
export function ExportSheet({ onClose }: { onClose: () => void }) {
  const [period, setPeriod] = useState<'month' | 'year' | 'all'>('month');
  const [busy, setBusy] = useState(false);
  const send = async (format: 'csv' | 'xlsx') => {
    setBusy(true);
    try {
      await api.exportToChat(format, period);
      alertMsg('Файл отправлен в чат с ботом');
      onClose();
    } catch (e) {
      alertMsg((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Sheet title="Выгрузка истории" onClose={onClose}>
      <div className="seg">{PERIODS.map(([id, t]) => <button key={id} className={period === id ? 'on' : ''} onClick={() => setPeriod(id)}>{t}</button>)}</div>
      <p className="hint" style={{ margin: '8px 0' }}>Файл придёт в чат с ботом: суммы, комиссии, контакты, комментарии и ссылки Tronscan.</p>
      <div className="row">
        <button disabled={busy} onClick={() => send('xlsx')}>Excel</button>
        <button className="secondary" disabled={busy} onClick={() => send('csv')}>CSV</button>
      </div>
    </Sheet>
  );
}

import { useState } from 'react';
import { type Tx } from '../lib/api';
import { fmt, plural, shortAddr } from '../lib/money';
import { byDay, dayTitle, needsNote, type Op } from '../lib/ops';
import { Avatar } from '../ui';
import { Icon } from '../icons';

const who = (t: Tx) => t.contactName ?? t.label;

function Subtitle({ o }: { o: Op }) {
  const t = o.main;
  if (t.suspicious) return <span className="sub red">Возможна подмена адреса</span>;
  if (t.status === 'failed') return <span className="sub red">Не прошёл{t.failReason ? `: ${t.failReason}` : ''}</span>;
  if (t.status === 'pending') return <span className="sub">Ждёт подтверждения в сети</span>;
  if (t.internal) return <span className="sub">Между своими адресами</span>;
  if (needsNote(o)) return <span className="sub act">Добавить комментарий</span>;
  return <span className="sub">{t.category ?? t.note ?? o.test?.note}{o.test ? ' · тест и остаток' : ''}</span>;
}

export function OpRow({ o, hide, onOpen }: { o: Op; hide?: boolean; onOpen: (o: Op) => void }) {
  const t = o.main;
  const name = who(t);
  const sign = t.internal ? '' : t.direction === 'in' ? '+' : '−';
  return (
    <button className="item" onClick={() => onOpen(o)}>
      {name && !t.internal ? <Avatar small name={name} /> : <Avatar small icon={t.internal ? 'swap' : t.direction === 'in' ? 'down' : 'up'} />}
      <span className="grow"><b>{t.internal ? 'Перенос на новый адрес' : name ?? shortAddr(t.counterparty)}</b><Subtitle o={o} /></span>
      <span className={`amt${t.direction === 'in' && !t.internal && !t.suspicious ? ' in' : ''}`}>{sign}{hide ? '•••' : fmt(o.amountRaw)}</span>
    </button>
  );
}

/** Операции по дням. Подозрительные переводы за день свёрнуты в одну строку: из них чаще всего копируют чужой адрес. */
export function OpDays({ ops, hide, onOpen }: { ops: Op[]; hide?: boolean; onOpen: (o: Op) => void }) {
  return (
    <div className="list">
      {byDay(ops).map(({ day, ops: list }) => (
        <div key={day}>
          <div className="day">{dayTitle(day)}</div>
          {list.filter((o) => !o.main.suspicious).map((o) => <OpRow key={o.key} o={o} hide={hide} onOpen={onOpen} />)}
          <Folded list={list.filter((o) => o.main.suspicious)} hide={hide} onOpen={onOpen} />
        </div>
      ))}
    </div>
  );
}

function Folded({ list, hide, onOpen }: { list: Op[]; hide?: boolean; onOpen: (o: Op) => void }) {
  const [open, setOpen] = useState(false);
  if (!list.length) return null;
  if (open) return <>{list.map((o) => <OpRow key={o.key} o={o} hide={hide} onOpen={onOpen} />)}</>;
  const n = list.length;
  return (
    <button className="folded" onClick={() => setOpen(true)}>
      <Icon name="warn" size={18} />
      <span className="grow">{n === 1 ? `Скрыт подозрительный перевод ${hide ? '•••' : fmt(list[0]!.amountRaw)} USDT` : `${plural(n, 'Скрыт', 'Скрыты', 'Скрыто')} ${n} ${plural(n, 'подозрительный перевод', 'подозрительных перевода', 'подозрительных переводов')}`}</span>
      <Icon name="right" size={16} />
    </button>
  );
}

/** Быстрый выбор категории. */
export function CategoryChips({ list, value, onPick }: { list: string[]; value: string; onPick: (v: string) => void }) {
  return <div className="chips">{list.map((c) => <button key={c} className={value === c ? 'on' : ''} aria-pressed={value === c} onClick={() => onPick(value === c ? '' : c)}>{c}</button>)}</div>;
}

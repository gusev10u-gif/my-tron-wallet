import { useEffect, useState, type ReactNode } from 'react';
import { nativeBack, useBack } from './lib/back';
import { addrGroups } from './lib/money';
import { tg } from './lib/telegram';
import { Icon, type IconName } from './icons';

export function navigate(path: string) {
  location.hash = '#/' + path.replace(/^\//, '');
}

export function hashQuery(): URLSearchParams {
  return new URLSearchParams(location.hash.split('?')[1] ?? '');
}

export function useRoute(): string {
  const get = () => location.hash.replace(/^#\/?/, '').split('?')[0] ?? '';
  const [r, setR] = useState(get);
  useEffect(() => {
    const on = () => setR(get());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return r;
}

/**
 * Шапка экрана. back: путь, действие или null (возвращаться некуда). В Telegram «Назад» — кнопка самого
 * Telegram, поэтому свою стрелку рисуем только там, где её нет.
 */
export function Top({ title, back = '', right }: { title: string; back?: string | (() => void) | null; right?: ReactNode }) {
  const go = back === null ? null : typeof back === 'string' ? () => navigate(back) : back;
  useBack(go);
  return (
    <div className="top">
      <span>{go && !nativeBack && <IconBtn icon="left" label="Назад" size={24} onClick={go} />}</span>
      <h1>{title}</h1>
      <span>{right}</span>
    </div>
  );
}

export function IconBtn({ icon, label, onClick, size = 20 }: { icon: IconName; label: string; onClick: () => void; size?: number }) {
  return <button className="iconbtn" aria-label={label} onClick={onClick}><Icon name={icon} size={size} /></button>;
}

const TABS: Array<[string, IconName, string]> = [['', 'wallet', 'Кошелёк'], ['history', 'list', 'История'], ['contacts', 'people', 'Контакты'], ['settings', 'sliders', 'Настройки']];

/** Нижняя панель: четыре главных раздела. */
export function TabBar({ on }: { on: string }) {
  return (
    <nav className="tabbar">
      {TABS.map(([path, icon, title]) => (
        <button key={path} className={on === path ? 'on' : ''} aria-current={on === path ? 'page' : undefined} onClick={() => navigate(path)}><Icon name={icon} size={24} />{title}</button>
      ))}
    </nav>
  );
}

/** Адрес целиком, группами по 4 символа. with: другой адрес, отличия от которого выделить красным. */
export function Addr({ a, diff }: { a: string; diff?: string }) {
  const other = diff ? addrGroups(diff) : null;
  return <span className="adr" aria-label={a}>{addrGroups(a).map((g, i) => <span key={i}><span className={other && other[i] !== g ? 'x' : ''}>{g}</span></span>)}</span>;
}

export function Avatar({ name, trusted, small, icon }: { name?: string; trusted?: boolean; small?: boolean; icon?: IconName }) {
  return (
    <span className={`ava${small ? ' sm' : ''}`}>
      {icon ? <Icon name={icon} size={19} /> : (name?.trim()[0] ?? '?').toUpperCase()}
      {trusted && <i aria-label="проверенный">★</i>}
    </span>
  );
}

/** Шторка снизу: выбор без ухода с экрана. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useBack(onClose);
  return (
    <div className="sheet-wrap" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" role="dialog" aria-label={title}>
        <div className="between"><b className="sheet-title">{title}</b><IconBtn icon="close" label="Закрыть" onClick={onClose} /></div>
        {children}
      </div>
    </div>
  );
}

/** Строка выбора внутри шторки. */
export function Option({ on, title, hint, value, onClick }: { on?: boolean; title: string; hint?: string; value?: string; onClick: () => void }) {
  return (
    <button className="option" onClick={onClick}>
      <span className="grow"><span>{title}</span>{hint && <span className="hint">{hint}</span>}</span>
      {value && <span className="nowrap">{value}</span>}
      {on !== undefined && <span className="tick">{on && <Icon name="check" width={2.2} />}</span>}
    </button>
  );
}

/** Строка настройки или действия: слева название, справа значение и стрелка. */
export function Row({ icon, title, value, accent, onClick }: { icon?: ReactNode; title: ReactNode; value?: ReactNode; accent?: boolean; onClick?: () => void }) {
  const body = <>{icon}<span className="grow">{title}</span>{value != null && <span className={accent ? 'accent' : 'hint'}>{value}</span>}{onClick && <Icon name="right" size={16} />}</>;
  return onClick ? <button className="set" onClick={onClick}>{body}</button> : <div className="set">{body}</div>;
}

/** Тонкая строка-напоминание на главном экране. */
export function Line({ children, kind, onClick }: { children: ReactNode; kind?: 'danger'; onClick: () => void }) {
  return <button className={`line${kind ? ` ${kind}` : ''}`} onClick={onClick}><i /><span className="grow">{children}</span><Icon name="right" size={18} /></button>;
}

export function Banner({ kind = 'info', children }: { kind?: 'info' | 'warn' | 'danger'; children: ReactNode }) {
  return <div className={`banner ${kind}`}>{children}</div>;
}

export function alertMsg(msg: string) {
  if (tg?.showAlert) tg.showAlert(msg);
  else alert(msg);
}

export function confirmMsg(msg: string): Promise<boolean> {
  return new Promise((res) => (tg?.showConfirm ? tg.showConfirm(msg, res) : res(confirm(msg))));
}

export async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function PinPad({ title, hint, onDone, error, busy, onBiometric, bioLabel, onCancel }: { title: string; hint?: string; onDone: (pin: string) => void; error?: string; busy?: boolean; onBiometric?: () => void; bioLabel?: string; onCancel?: () => void }) {
  const [pin, setPin] = useState('');
  useEffect(() => {
    if (error) setPin('');
  }, [error]);
  const press = (d: string) => {
    if (busy) return;
    const next = (pin + d).slice(0, 6);
    setPin(next);
    if (next.length === 6) {
      setPin('');
      onDone(next);
    }
  };
  return (
    <div className="pinscreen">
      {onCancel && <Top title="" back={onCancel} />}
      <div className="pinhead">
        <span className="pinlock"><Icon name="lock" size={22} /></span>
        <div className="pintitle">{title}</div>
        {hint && <p className="hint" style={{ textAlign: 'center', maxWidth: 300 }}>{hint}</p>}
        <div className="pin">{Array.from({ length: 6 }, (_, i) => <i key={i} className={i < pin.length ? 'on' : ''} />)}</div>
        <p className={`pinmsg ${error ? 'err' : 'hint'}`}>{error || (busy ? 'Проверка…' : '\u00a0')}</p>
      </div>
      <Keypad onKey={(k) => (k === 'back' ? setPin(pin.slice(0, -1)) : press(k))} left={onBiometric ? <button aria-label={bioLabel ?? 'Face ID'} onClick={onBiometric} className="biokey"><Icon name="face" size={30} width={1.6} /></button> : <span />} />
    </div>
  );
}

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
/** Цифровая клавиатура: PIN и сумма. Левая нижняя клавиша зависит от экрана. */
export function Keypad({ onKey, left, compact }: { onKey: (k: string) => void; left: ReactNode; compact?: boolean }) {
  return (
    <div className={`keypad${compact ? ' compact' : ''}`}>
      {DIGITS.map((d) => <button key={d} onClick={() => onKey(d)}>{d}</button>)}
      {left}
      <button onClick={() => onKey('0')}>0</button>
      <button aria-label="Стереть" onClick={() => onKey('back')}><Icon name="backspace" size={26} /></button>
    </div>
  );
}

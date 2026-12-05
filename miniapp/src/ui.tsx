import { useEffect, useState, type ReactNode } from 'react';
import { splitAddr } from './lib/money';
import { tg } from './lib/telegram';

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

export function Top({ title, back = '' }: { title: string; back?: string | null }) {
  return (
    <div className="top">
      {back !== null && <button className="link" onClick={() => navigate(back)}>‹ Назад</button>}
      <h1 style={{ margin: 0 }}>{title}</h1>
    </div>
  );
}

/** Адрес с выделенными первыми и последними 6 символами */
export function Addr({ a }: { a: string }) {
  const [h, m, t] = splitAddr(a);
  return <span className="mono addr"><b>{h}</b>{m}<b>{t}</b></span>;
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

export function PinPad({ title, hint, onDone, error, busy }: { title: string; hint?: string; onDone: (pin: string) => void; error?: string; busy?: boolean }) {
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
    <div>
      <h1 style={{ textAlign: 'center' }}>{title}</h1>
      {hint && <p className="hint" style={{ textAlign: 'center' }}>{hint}</p>}
      <div className="pin">{Array.from({ length: 6 }, (_, i) => <i key={i} className={i < pin.length ? 'on' : ''} />)}</div>
      {error && <p style={{ color: 'var(--danger)', textAlign: 'center' }}>{error}</p>}
      {busy && <p className="hint" style={{ textAlign: 'center' }}>Проверка…</p>}
      <div className="keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => <button key={d} onClick={() => press(d)}>{d}</button>)}
        <span />
        <button onClick={() => press('0')}>0</button>
        <button onClick={() => setPin(pin.slice(0, -1))}>⌫</button>
      </div>
    </div>
  );
}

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
      <span className="top-side">{back !== null && <button className="link" onClick={() => navigate(back)}>‹ Назад</button>}</span>
      <h1>{title}</h1>
      <span className="top-side" />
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

export function PinPad({ title, hint, onDone, error, busy, onBiometric, bioLabel }: { title: string; hint?: string; onDone: (pin: string) => void; error?: string; busy?: boolean; onBiometric?: () => void; bioLabel?: string }) {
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
      <div className="pinhead">
        <span className="pinlock"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 11V7a5 5 0 0 1 10 0v4M5 11h14v10H5z" /></svg></span>
        <div className="pintitle">{title}</div>
        {hint && <p className="hint" style={{ textAlign: 'center', maxWidth: 300 }}>{hint}</p>}
        <div className="pin">{Array.from({ length: 6 }, (_, i) => <i key={i} className={i < pin.length ? 'on' : ''} />)}</div>
        <p className="pinmsg" style={{ color: error ? 'var(--danger)' : 'var(--hint)' }}>{error || (busy ? 'Проверка…' : '\u00a0')}</p>
      </div>
      <div className="keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => <button key={d} onClick={() => press(d)}>{d}</button>)}
        {onBiometric ? (
          <button aria-label={bioLabel ?? 'Face ID'} onClick={onBiometric} className="biokey">
            <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M9 9v1M15 9v1M12 9v4h-1M9 16a4 4 0 0 0 6 0" /></svg>
          </button>
        ) : <span />}
        <button onClick={() => press('0')}>0</button>
        <button aria-label="Стереть" onClick={() => setPin(pin.slice(0, -1))}>⌫</button>
      </div>
    </div>
  );
}

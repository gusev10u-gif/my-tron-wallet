import { useEffect, useState } from 'react';
import { api, type Peer } from '../lib/api';

const COLORS = ['#dbeafe', '#d1fae5', '#ede9fe', '#fde68a', '#fce7f3'];

/** Ряд из 5 последних собеседников в Telegram. Пустой, если Telegram не подключён. */
export function useRecentPeers() {
  const [peers, setPeers] = useState<Peer[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api.tgStatus()
      .then((s) => (s.connected ? api.tgRecent().then(setPeers) : setPeers([])))
      .catch((e) => { setError((e as Error).message); setPeers([]); });
  }, []);
  return { peers, error };
}

export function PeerRow({ peers, onPick, selected }: { peers: Peer[]; onPick: (p: Peer) => void; selected?: string }) {
  return (
    <div className="peers">
      {peers.map((p, i) => (
        <button key={p.id} className={`peer${selected === p.id ? ' on' : ''}`} onClick={() => onPick(p)} aria-label={`Выбрать ${p.name}`}>
          <span className="ava" style={{ background: COLORS[i % COLORS.length] }}>{(p.name[0] ?? '?').toUpperCase()}</span>
          <span className="nm">{p.name.split(' ')[0]}</span>
        </button>
      ))}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { api, type Contact, type Peer } from '../lib/api';
import { Avatar } from '../ui';

/** Пять последних собеседников в Telegram. Пустой список, если Telegram не подключён. */
export function useRecentPeers() {
  const [peers, setPeers] = useState<Peer[] | null>(null);
  useEffect(() => {
    api.tgStatus()
      .then((s) => (s.connected ? api.tgRecent().then(setPeers) : setPeers([])))
      .catch(() => setPeers([]));
  }, []);
  return peers;
}

export function PeerRow({ peers, onPick }: { peers: Peer[]; onPick: (p: Peer) => void }) {
  return (
    <div className="people">
      {peers.map((p) => <button key={p.id} onClick={() => onPick(p)}><Avatar name={p.name} /><span>{p.name.split(' ')[0]}</span></button>)}
    </div>
  );
}

/** Тот же ряд, когда Telegram не подключён: контакты, проверенные первыми. */
export function ContactRow({ contacts, onPick }: { contacts: Contact[]; onPick: (c: Contact) => void }) {
  const list = [...contacts].sort((a, b) => Number(b.trusted) - Number(a.trusted)).slice(0, 5);
  return (
    <div className="people">
      {list.map((c) => <button key={c.address} onClick={() => onPick(c)}><Avatar name={c.name} trusted={c.trusted} /><span>{c.name}</span></button>)}
    </div>
  );
}

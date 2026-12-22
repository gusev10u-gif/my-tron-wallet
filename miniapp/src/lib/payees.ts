import type { Contact, Peer, Suggestion } from './api';
import { findSimilar } from './poison';

/** Строка в списке «Кому»: контакт, чат Telegram или и то и другое. */
export interface Payee {
  key: string;
  name: string;
  contact: Contact | null;
  peer: Peer | null;
}

const words = (s: string) => s.toLowerCase().split(/\s+/).filter(Boolean);
const firstWord = (s: string) => words(s)[0] ?? '';

/**
 * Один ли это человек. Совпадения адреса в чате мало: адрес Сергея могли переслать и в чат с Мариной,
 * а от объединения зависит, кому уйдёт сообщение о переводе. Поэтому нужно и имя.
 */
function samePerson(c: Contact, p: Peer, suggestions: Suggestion[] | undefined): boolean {
  if (words(c.name).join(' ') === words(p.name).join(' ')) return !suggestions?.length || suggestions.some((s) => s.address === c.address);
  return firstWord(c.name) === firstWord(p.name) && !!suggestions?.some((s) => s.address === c.address);
}

/** Контакты и последние чаты одним списком, без повторов. Чаты первыми: им платят чаще всего. */
export function mergePayees(contacts: Contact[], peers: Peer[], found: Record<string, Suggestion[]>): Payee[] {
  const used = new Set<string>();
  const out: Payee[] = peers.map((peer) => {
    const contact = contacts.find((c) => !used.has(c.address) && samePerson(c, peer, found[peer.id])) ?? null;
    if (contact) used.add(contact.address);
    return { key: `p${peer.id}`, name: contact?.name ?? peer.name, contact, peer };
  });
  for (const c of [...contacts].sort((a, b) => Number(b.trusted) - Number(a.trusted) || a.name.localeCompare(b.name, 'ru')))
    if (!used.has(c.address)) out.push({ key: c.address, name: c.name, contact: c, peer: null });
  return out;
}

export function filterPayees(list: Payee[], q: string): Payee[] {
  const s = q.trim().toLowerCase();
  if (!s) return list;
  return list.filter((p) => [p.name, p.peer?.name, p.peer?.username, p.contact?.label, p.contact?.address].some((x) => x?.toLowerCase().includes(s)));
}

/** Самое свежее сообщение с адресом за двое суток. Похожие на подмену сюда не попадают. */
export function freshSuggestion(peers: Peer[], found: Record<string, Suggestion[]>, contacts: Contact[], now = Date.now()): { peer: Peer; s: Suggestion } | null {
  let best: { peer: Peer; s: Suggestion } | null = null;
  for (const peer of peers)
    for (const s of found[peer.id] ?? [])
      if (now - s.date < 48 * 3600_000 && !findSimilar(s.address, contacts) && (!best || s.date > best.s.date)) best = { peer, s };
  return best;
}

import { useEffect, useState } from 'react';
import { api, type Contact } from '../lib/api';
import { isTronAddress } from '../lib/wallet';
import { findSimilar } from '../lib/poison';
import { Addr, Avatar, Banner, IconBtn, TabBar, Top, alertMsg, confirmMsg, copy, hashQuery, navigate } from '../ui';
import { Icon } from '../icons';
import { useWallet } from '../wallet-context';
import { haptic } from '../lib/telegram';

const LABELS = ['Поставщик', 'Клиент', 'Биржа', 'Личное'];

/** Адресная книга с метками и проверенными адресами (★). */
export function Contacts() {
  const [list, setList] = useState<Contact[] | null>(null);
  const [edit, setEdit] = useState<Contact | 'new' | null>(() => (hashQuery().get('add') ? 'new' : null));
  const [filter, setFilter] = useState('');
  const load = () => api.contacts().then(setList).catch(() => setList([]));
  useEffect(() => { void load(); }, []);

  if (edit) return <ContactForm initial={edit === 'new' ? null : edit} all={list ?? []} onClose={() => { setEdit(null); void load(); }} />;

  const labels = [...new Set((list ?? []).map((c) => c.label).filter(Boolean))] as string[];
  const shown = (list ?? []).filter((c) => !filter || c.label === filter);
  return (
    <>
      <div>
        <Top title="Контакты" back={null} right={<IconBtn icon="plus" label="Добавить контакт" size={24} onClick={() => setEdit('new')} />} />
        {labels.length > 1 && (
          <div className="chips">
            <button className={filter === '' ? 'on' : ''} onClick={() => setFilter('')}>Все</button>
            {labels.map((l) => <button key={l} className={filter === l ? 'on' : ''} onClick={() => setFilter(l)}>{l}</button>)}
          </div>
        )}
        <div className="list">
          {shown.map((c) => (
            <button key={c.address} className="item" onClick={() => setEdit(c)}>
              <Avatar small name={c.name} trusted={c.trusted} />
              <span className="grow"><b>{c.name}</b><span className="sub">{[c.label, c.trusted ? 'проверенный' : `${c.address.slice(0, 6)}…${c.address.slice(-6)}`].filter(Boolean).join(' · ')}</span></span>
              <Icon name="right" size={18} />
            </button>
          ))}
        </div>
        {list && list.length === 0 && (
          <div className="center" style={{ marginTop: 40 }}>
            <p style={{ marginBottom: 14 }}>Сохраните адреса, на которые платите: кошелёк узнает похожую подделку.</p>
            <button className="secondary small" onClick={() => setEdit('new')}>Добавить контакт</button>
          </div>
        )}
        {list && list.length > 0 && <p className="hint">★ проверенный адрес: для сумм больше 10 000 USDT не нужна галочка «Адрес проверен».</p>}
      </div>
      <TabBar on="contacts" />
    </>
  );
}

function ContactForm({ initial, all, onClose }: { initial: Contact | null; all: Contact[]; onClose: () => void }) {
  const w = useWallet();
  const q = hashQuery();
  const [address, setAddress] = useState(initial?.address ?? q.get('address') ?? '');
  const [name, setName] = useState(initial?.name ?? '');
  const [label, setLabel] = useState(initial?.label ?? '');
  const [trusted, setTrusted] = useState(initial?.trusted ?? false);
  const [err, setErr] = useState('');
  const valid = isTronAddress(address.trim());
  const similar = valid && !initial ? findSimilar(address.trim(), all) : null;
  const dup = !initial && all.some((c) => c.address === address.trim());

  const save = async () => {
    try {
      await api.addContact(address.trim(), name.trim(), { label: label.trim() || null, trusted });
      haptic('success');
      onClose();
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div>
      <Top title={initial ? initial.name : 'Новый контакт'} back={onClose} />
      {initial ? (
        <>
          <div className="card"><Addr a={initial.address} /></div>
          <div className="row">
            {w.canSign && <button className="outline" onClick={() => navigate(`send?to=${initial.address}`)}><Icon name="up" />Перевести</button>}
            <button className="outline" onClick={async () => { if (await copy(initial.address)) alertMsg('Адрес скопирован'); }}><Icon name="copy" />Адрес</button>
          </div>
        </>
      ) : (
        <>
          <label>Адрес TRON</label>
          <input className="mono" aria-label="Адрес TRON" placeholder="T…" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={address} onChange={(e) => setAddress(e.target.value.trim())} />
        </>
      )}
      {address && !valid && <p className="err">Неверный адрес TRON</p>}
      {dup && <p className="err">Такой адрес уже есть в контактах</p>}
      {similar && (
        <Banner kind="danger">
          <b>Это не адрес «{similar.name}».</b> Начало и конец похожи, середина другая. Так подменяют адреса.
          <div className="hint" style={{ margin: '10px 0 6px' }}>Вы вводите</div><Addr a={address.trim()} diff={similar.address} />
          <div className="hint" style={{ margin: '10px 0 6px' }}>«{similar.name}» в контактах</div><Addr a={similar.address} />
        </Banner>
      )}
      <label>Имя</label>
      <input value={name} maxLength={64} aria-label="Имя" placeholder="Как подписать" onChange={(e) => setName(e.target.value)} />
      <label>Метка</label>
      <input value={label} maxLength={32} aria-label="Метка" placeholder="Например, Поставщик" onChange={(e) => setLabel(e.target.value)} />
      <div className="chips">
        {LABELS.map((l) => <button key={l} className={label === l ? 'on' : ''} onClick={() => setLabel(label === l ? '' : l)}>{l}</button>)}
      </div>
      <label className="check">
        <input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />
        <span>★ Проверенный адрес: галочка не нужна и для сумм больше 10 000 USDT</span>
      </label>
      {err && <Banner kind="danger">{err}</Banner>}
      {initial && (
        <button className="link red" onClick={async () => {
          if (!(await confirmMsg(`Удалить контакт «${initial.name}»? История переводов останется.`))) return;
          try { await api.deleteContact(initial.address); onClose(); } catch (e) { setErr((e as Error).message); }
        }}>Удалить контакт</button>
      )}
      <div className="foot"><button disabled={!valid || !name.trim() || dup} onClick={save}>Сохранить</button></div>
    </div>
  );
}

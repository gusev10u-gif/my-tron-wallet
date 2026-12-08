import { useEffect, useState } from 'react';
import { api, type Contact, type Settings } from '../lib/api';
import { isTronAddress } from '../lib/wallet';
import { findSimilar } from '../lib/poison';
import { Addr, Banner, Top, confirmMsg, hashQuery } from '../ui';
import { haptic } from '../lib/telegram';

const LABELS = ['Поставщик', 'Клиент', 'Биржа', 'Личное'];

/** Адресная книга с метками, белый список и лимит перевода без дополнительной проверки. */
export function Contacts() {
  const [list, setList] = useState<Contact[] | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [limit, setLimit] = useState('');
  const [limitSaved, setLimitSaved] = useState(false);
  const [edit, setEdit] = useState<Contact | 'new' | null>(() => (hashQuery().get('add') ? 'new' : null));
  const [filter, setFilter] = useState('');
  const load = () => api.contacts().then(setList).catch(() => setList([]));
  useEffect(() => {
    void load();
    api.settings().then((s) => { setSettings(s); setLimit(String(s.transferLimitUsdt)); }).catch(() => undefined);
  }, []);

  if (edit) return <ContactForm initial={edit === 'new' ? null : edit} all={list ?? []} onClose={() => { setEdit(null); void load(); }} />;

  const shown = (list ?? []).filter((c) => !filter || c.label === filter);
  const labels = [...new Set((list ?? []).map((c) => c.label).filter(Boolean))] as string[];
  return (
    <div>
      <Top title="Контакты" />
      <div className="card">
        <h2 style={{ marginBottom: 10 }}>Защита переводов</h2>
        <label style={{ marginTop: 0 }}>Лимит без дополнительной проверки, USDT</label>
        <div className="row" style={{ marginTop: 10 }}>
          <input style={{ flex: 3 }} inputMode="numeric" value={limit} onChange={(e) => { setLimit(e.target.value.replace(/\D/g, '')); setLimitSaved(false); }} />
          <button className="secondary" style={{ flex: 1 }} disabled={!limit || Number(limit) === settings?.transferLimitUsdt}
            onClick={async () => { const s = await api.saveSettings({ transferLimitUsdt: Number(limit) }); setSettings(s); setLimitSaved(true); haptic('success'); }}>OK</button>
        </div>
        <p className="hint" style={{ marginTop: 8 }}>
          {limitSaved ? 'Сохранено. ' : ''}Перевод больше лимита или на адрес не из белого списка ★ потребует ввести последние 6 символов адреса ещё раз.
        </p>
      </div>

      {labels.length > 0 && (
        <div className="chips">
          <button className={filter === '' ? 'on' : ''} onClick={() => setFilter('')}>Все</button>
          {labels.map((l) => <button key={l} className={filter === l ? 'on' : ''} onClick={() => setFilter(l)}>{l}</button>)}
        </div>
      )}

      <div className="card" style={{ paddingTop: 4, paddingBottom: 4 }}>
        {list === null && <p className="hint" style={{ padding: 10 }}>Загрузка…</p>}
        {list?.length === 0 && <p className="hint" style={{ padding: 10 }}>Контактов пока нет.</p>}
        {shown.map((c) => (
          <div key={c.address} className="contact" onClick={() => setEdit(c)}>
            <span className="txicon">{c.trusted ? '★' : (c.name[0] ?? '?').toUpperCase()}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="between"><b>{c.name}</b>{c.label && <span className="tag">{c.label}</span>}</div>
              <div className="hint mono" style={{ fontSize: 13 }}>{c.address.slice(0, 6)}…{c.address.slice(-6)}{c.trusted ? ' · белый список' : ''}</div>
            </div>
          </div>
        ))}
      </div>
      <button onClick={() => setEdit('new')}>Добавить контакт</button>
    </div>
  );
}

function ContactForm({ initial, all, onClose }: { initial: Contact | null; all: Contact[]; onClose: () => void }) {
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
      <Top title={initial ? initial.name : 'Новый контакт'} back={null} />
      <label>Адрес TRON</label>
      {initial ? <div className="card"><Addr a={initial.address} /></div> : (
        <input className="mono" placeholder="T…" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={address} onChange={(e) => setAddress(e.target.value.trim())} />
      )}
      {address && !valid && <p className="err">Неверный адрес TRON</p>}
      {dup && <p className="err">Такой адрес уже есть в контактах</p>}
      {similar && (
        <Banner kind="danger"><b>Похож на «{similar.name}», но это другой адрес.</b> Совпадают только первые и последние символы. Так выглядит подмена адреса.<div style={{ marginTop: 6 }}><Addr a={similar.address} /></div></Banner>
      )}
      <label>Имя</label>
      <input value={name} maxLength={64} placeholder="Как подписать" onChange={(e) => setName(e.target.value)} />
      <label>Метка</label>
      <input value={label} maxLength={32} placeholder="Например, Поставщик" onChange={(e) => setLabel(e.target.value)} />
      <div className="chips" style={{ marginTop: 6 }}>
        {LABELS.map((l) => <button key={l} className={label === l ? 'on' : ''} onClick={() => setLabel(label === l ? '' : l)}>{l}</button>)}
      </div>
      <label className="check" style={{ marginTop: 12 }}>
        <input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />
        <span>★ Белый список: переводы до лимита без дополнительной проверки</span>
      </label>
      {err && <Banner kind="danger">{err}</Banner>}
      <p />
      <button disabled={!valid || !name.trim() || dup} onClick={save}>Сохранить</button>
      {initial && (
        <button className="link" style={{ color: 'var(--danger)' }} onClick={async () => {
          if (!(await confirmMsg(`Удалить контакт «${initial.name}»? История переводов останется.`))) return;
          await api.deleteContact(initial.address);
          onClose();
        }}>Удалить контакт</button>
      )}
      <button className="link" onClick={onClose}>‹ К контактам</button>
    </div>
  );
}

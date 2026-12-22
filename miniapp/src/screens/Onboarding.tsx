import { useMemo, useState } from 'react';
import { newMnemonic, pickCheckPositions, deriveAccount, isValidMnemonic, normalizeMnemonic } from '../lib/wallet';
import { encryptSecret } from '../lib/crypto';
import { saveSeedBlob, type KeyStore } from '../lib/storage';
import { api, ApiError } from '../lib/api';
import { Banner, PinPad, confirmMsg, Addr } from '../ui';
import { shortAddr } from '../lib/money';
import { Icon } from '../icons';
import { haptic } from '../lib/telegram';

type Step = 'restore' | 'intro' | 'show' | 'check' | 'pin1' | 'pin2' | 'saving' | 'done';

export function Onboarding({ store, network, serverAddress, walletIndex = 0, onDone }: { store: KeyStore; network: string; serverAddress: string | null; /** номер текущего адреса в сид-фразе (после плановой смены больше 0) */ walletIndex?: number; onDone: () => void }) {
  // Кошелёк уже есть (создан на другом устройстве): по умолчанию — восстановление по сид-фразе.
  const [step, setStep] = useState<Step>(serverAddress ? 'restore' : 'intro');
  const [restored, setRestored] = useState(false);
  const [phrase, setPhrase] = useState('');
  const [words, setWords] = useState<12 | 24>(12);
  const [mnemonic, setMnemonic] = useState('');
  const [pin1, setPin1] = useState('');
  const [err, setErr] = useState('');
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const list = mnemonic.split(' ');
  const positions = useMemo(() => (mnemonic ? pickCheckPositions(list.length) : []), [mnemonic]);
  const index = restored ? walletIndex : 0;
  const address = useMemo(() => (mnemonic ? deriveAccount(mnemonic, index).address : ''), [mnemonic, index]);

  if (step === 'restore') {
    const restore = () => {
      setErr('');
      const m = normalizeMnemonic(phrase);
      if (!isValidMnemonic(m)) { setErr('Фраза не подходит: проверьте слова и их порядок (12 или 24 слова через пробел).'); return; }
      const a = deriveAccount(m, walletIndex).address;
      if (serverAddress && a !== serverAddress) {
        setErr(`Эта фраза от другого адреса (${a.slice(0, 6)}…${a.slice(-6)}), а ваш кошелёк — ${serverAddress.slice(0, 6)}…${serverAddress.slice(-6)}.`);
        return;
      }
      setPhrase('');
      setMnemonic(m);
      setRestored(true);
      setStep('pin1');
    };
    return (
      <div>
        <h1>Подключить кошелёк</h1>
        {serverAddress && <p className="hint">Ваш кошелёк {shortAddr(serverAddress)} создан на другом устройстве. Ключ хранится только там, поэтому здесь его нужно восстановить по сид-фразе, которую вы записали.</p>}
        <textarea rows={4} autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="слово1 слово2 слово3 …" value={phrase} onChange={(e) => setPhrase(e.target.value)} />
        <p className="hint">Фраза не уходит на сервер: она шифруется вашим PIN и хранится только на этом телефоне.</p>
        {err && <Banner kind="danger">{err}</Banner>}
        <button disabled={!phrase.trim()} onClick={restore}>Восстановить</button>
        <button className="link" onClick={async () => {
          if (await confirmMsg('Создать НОВЫЙ кошелёк? У него будет другой адрес, а деньги останутся на старом. Делайте так, только если потеряли сид-фразу старого.')) { setErr(''); setStep('intro'); }
        }}>Создать новый кошелёк вместо этого</button>
      </div>
    );
  }

  if (step === 'intro')
    return (
      <div>
        <h1>Новый кошелёк</h1>
        {network === 'nile' && <Banner kind="info">Тестовая сеть Nile, монеты ненастоящие.</Banner>}
        {network === 'mainnet' && <Banner kind="warn">Основная сеть TRON — здесь настоящие деньги. Это новая сид-фраза, не та, что была в тестовой сети.</Banner>}
        <p>Сейчас на этом телефоне будет создана сид-фраза — единственный ключ к деньгам.</p>
        <div className="card">
          <p>• Запишите её на бумаге и храните отдельно от телефона.</p>
          <p>• Никому не показывайте и не отправляйте — ни в чат, ни боту, ни «поддержке».</p>
          <p>• Потеряете и телефон, и фразу — деньги не вернуть.</p>
        </div>
        {serverAddress && <Banner kind="warn">Сервер уже наблюдает за адресом {shortAddr(serverAddress)}. Новый кошелёк заменит его.</Banner>}
        <div className="seg">
          <button className={words === 12 ? 'on' : ''} onClick={() => setWords(12)}>12 слов</button>
          <button className={words === 24 ? 'on' : ''} onClick={() => setWords(24)}>24 слова</button>
        </div>
        <button onClick={() => { setMnemonic(newMnemonic(words)); setStep('show'); }}>Создать сид-фразу</button>
      </div>
    );

  if (step === 'show')
    return (
      <div>
        <h1>Запишите сид-фразу</h1>
        <p className="hint">Запишите слова по порядку. Скриншот делать не стоит: он попадёт в облако.</p>
        <div className="card seed">{list.map((w, i) => <div key={i}><span>{i + 1}</span>{w}</div>)}</div>
        <p className="hint">Адрес этого кошелька</p>
        <Addr a={address} />
        <button onClick={() => setStep('check')}>Я записал(а)</button>
      </div>
    );

  if (step === 'check') {
    const ok = positions.every((p) => (answers[p] ?? '').trim().toLowerCase() === list[p - 1]);
    return (
      <div>
        <h1>Проверка</h1>
        <p className="hint">Введите слова с указанными номерами.</p>
        {positions.map((p) => (
          <div key={p}>
            <label>Слово №{p}</label>
            <input autoCapitalize="off" autoCorrect="off" spellCheck={false} value={answers[p] ?? ''} onChange={(e) => setAnswers({ ...answers, [p]: e.target.value })} />
          </div>
        ))}
        <p />
        <button disabled={!ok} onClick={() => setStep('pin1')}>Дальше</button>
        <button className="link" onClick={() => setStep('show')}>Показать фразу ещё раз</button>
      </div>
    );
  }

  if (step === 'pin1')
    return <PinPad key="pin1" title="Придумайте PIN" hint="6 цифр. Им шифруется сид-фраза на этом телефоне." onDone={(p) => { setPin1(p); setErr(''); setStep('pin2'); }} />;

  if (step === 'pin2')
    return (
      <PinPad
        key="pin2"
        title="Повторите PIN"
        error={err}
        onDone={async (p) => {
          if (p !== pin1) {
            haptic('error');
            setErr('PIN не совпал, придумайте заново');
            setStep('pin1');
            return;
          }
          setStep('saving');
          try {
            const blob = await encryptSecret(mnemonic, p);
            await saveSeedBlob(store, blob, network === 'mainnet' ? 'mainnet' : 'nile');
            localStorage.setItem('address', address);
            localStorage.setItem('wallet_index', String(index));
            try {
              await api.setWallet(address, false, index);
            } catch (e) {
              if (e instanceof ApiError && e.status === 409) {
                const yes = await confirmMsg('На сервере сохранён другой адрес. Заменить его новым? История старого останется.');
                if (yes) await api.setWallet(address, true, index);
              } else throw e;
            }
            setMnemonic('');
            haptic('success');
            setStep('done');
          } catch (e) {
            setErr(`Не удалось сохранить: ${(e as Error).message}`);
            setStep('pin1');
          }
        }}
      />
    );

  if (step === 'saving') return <div className="status"><Icon name="lock" size={54} width={1.4} /><p>Шифрую и сохраняю…</p></div>;

  return (
    <div className="status">
      <div className="ring"><Icon name="check" size={42} width={2} /></div>
      <h1>{restored ? 'Кошелёк подключён' : 'Кошелёк создан'}</h1>
      <p className="hint">Ключ зашифрован и лежит в защищённом хранилище телефона. На сервер ушёл только адрес.</p>
      <button onClick={onDone}>Открыть кошелёк</button>
    </div>
  );
}

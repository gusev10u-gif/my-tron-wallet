import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useWallet } from '../wallet-context';
import { Addr, Banner, Top, copy } from '../ui';
import { haptic, tg } from '../lib/telegram';
import { api } from '../lib/api';
import { alertMsg, confirmMsg, navigate } from '../ui';
import { PeerRow, useRecentPeers } from './People';

export function Receive() {
  const w = useWallet();
  const address = w.localAddress ?? w.state.address ?? '';
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState(false);
  const { peers } = useRecentPeers();
  useEffect(() => {
    if (address) QRCode.toDataURL(address, { width: 440, margin: 1 }).then(setQr);
  }, [address]);

  return (
    <div>
      <Top title="Получить USDT" />
      <Banner kind="info">Принимайте только <b>USDT в сети TRON (TRC20)</b>. Другие сети и токены могут потеряться.{w.state.network === 'nile' ? ' 🧪 Сейчас тестовая сеть Nile.' : ''}</Banner>
      {qr && <img className="qr" src={qr} alt="QR" />}
      <div className="card" style={{ textAlign: 'center' }}><Addr a={address} />
        <div className="hint" style={{ marginTop: 6 }}>Адрес №{(w.state.walletIndex ?? 0) + 1} · <button className="link" style={{ minHeight: 0, padding: 0 }} onClick={() => navigate('wallets')}>сменить адрес</button></div>
      </div>
      <div className="row">
        <button onClick={async () => { if (await copy(address)) { setCopied(true); haptic('success'); setTimeout(() => setCopied(false), 1500); } }}>
          {copied ? 'Скопировано ✓' : 'Копировать'}
        </button>
        <button className="secondary" onClick={() => {
          if (navigator.share) navigator.share({ text: address }).catch(() => undefined);
          else tg?.openLink(`https://t.me/share/url?url=${encodeURIComponent(address)}`);
        }}>Поделиться</button>
      </div>
      {peers && peers.length > 0 && (
        <div className="card">
          <h2 style={{ marginBottom: 12 }}>Отправить адрес собеседнику</h2>
          <PeerRow peers={peers} onPick={async (p) => {
            if (!(await confirmMsg(`Отправить ваш адрес в чат с ${p.name}? Сообщение уйдёт от вашего имени.`))) return;
            try { await api.tgSendAddress(p.id); haptic('success'); alertMsg(`Адрес отправлен: ${p.name}`); }
            catch (e) { alertMsg((e as Error).message); }
          }} />
        </div>
      )}
      <p className="hint">Для получения USDT TRX не нужен. Уведомление придёт в бот после подтверждения в сети.</p>
    </div>
  );
}

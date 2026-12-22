import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useWallet } from '../wallet-context';
import { Addr, Top, alertMsg, confirmMsg, copy, navigate } from '../ui';
import { Icon } from '../icons';
import { haptic, tg } from '../lib/telegram';
import { api } from '../lib/api';
import { PeerRow, useRecentPeers } from './People';

export function Receive() {
  const w = useWallet();
  const address = w.localAddress ?? w.state.address ?? '';
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState(false);
  const peers = useRecentPeers();
  useEffect(() => {
    if (address) QRCode.toDataURL(address, { width: 440, margin: 1 }).then(setQr);
  }, [address]);

  return (
    <div>
      <Top title="Получить USDT" />
      {qr && <img className="qr" src={qr} alt="QR-код адреса" />}
      <div className="card"><Addr a={address} /></div>
      <p className="hint center">Только <b>USDT в сети TRON (TRC20)</b>. Другие сети и токены потеряются.{w.state.network === 'nile' ? ' Сейчас тестовая сеть Nile.' : ''}</p>
      <div className="row">
        <button onClick={async () => { if (await copy(address)) { setCopied(true); haptic('success'); setTimeout(() => setCopied(false), 1500); } }}>
          <Icon name={copied ? 'check' : 'copy'} />{copied ? 'Скопирован' : 'Копировать'}
        </button>
        <button className="outline" onClick={() => {
          if (navigator.share) navigator.share({ text: address }).catch(() => undefined);
          else tg?.openLink(`https://t.me/share/url?url=${encodeURIComponent(address)}`);
        }}><Icon name="share" />Поделиться</button>
      </div>
      {peers && peers.length > 0 && (
        <div>
          <div className="day">Отправить адрес собеседнику</div>
          <PeerRow peers={peers} onPick={async (p) => {
            if (!(await confirmMsg(`Отправить ваш адрес в чат с ${p.name}? Сообщение уйдёт от вашего имени.`))) return;
            try { await api.tgSendAddress(p.id); haptic('success'); alertMsg(`Адрес отправлен: ${p.name}`); }
            catch (e) { alertMsg((e as Error).message); }
          }} />
        </div>
      )}
      <button className="link" onClick={() => navigate('wallets')}>Адрес №{(w.state.walletIndex ?? 0) + 1}, сменить</button>
    </div>
  );
}

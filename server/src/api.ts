import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import type { Config } from './config.js';
import { parseTgSource, type Store, type TxRow } from './db.js';
import { isTronAddress, TronGridError, verifySignedTransfer, verifySignedTrxTransfer, type SignedTx, type TronClient } from './tron.js';
import { verifyInitData } from './auth.js';
import { getBalanceView } from './balance.js';
import { formatUsdt } from './money.js';
import { periodRange, toCsv, toXlsx } from './export.js';
import type { TgService } from './tg/client.js';
import { EnergyError, type EnergyRenter } from './energy.js';
import { RateService } from './rate.js';
import { looksLikeAddress } from './poisoning.js';
import { TYPICAL_TRANSFER_ENERGY } from './balance.js';
import { errSerializer } from './safe-log.js';
import { INTERNAL_NOTE } from './watcher.js';

export interface ApiDeps {
  config: Config;
  store: Store;
  tron: TronClient;
  onAddressChanged?: (address: string) => Promise<void>;
  /** Отправить файл владельцу в чат с ботом */
  sendDocument?: (file: Buffer, filename: string, caption: string) => Promise<void>;
  /** Подключение к аккаунту Telegram владельца (если настроено) */
  tg?: TgService;
  /** Для webhook-режима бота */
  webhook?: { path: string; handler: (req: FastifyRequest, reply: unknown) => Promise<unknown> };
  /** Аренда энергии (если провайдер подключён) */
  energy?: EnergyRenter;
  /** Курс USDT → RUB */
  rate?: RateService;
}

export type FeeMode = 'rent' | 'burn';
export const DEFAULT_TRANSFER_LIMIT_USDT = 1000;

/** «Отправил 12 000 USDT» + ссылка Tronscan: собеседнику после перевода. Без копеек, если их нет. */
export function txLinkText(totalRaw: bigint | string, link: string): string {
  return `Отправил ${formatUsdt(totalRaw).replace(/\.00$/, '')} USDT\n${link}`;
}

export function testNoticeText(amountRaw: string): string {
  return `Проверь тест ${formatUsdt(amountRaw).replace(/\.00$/, '')} USDT`;
}

function txView(t: TxRow, contactName: string | null) {
  return {
    hash: t.tx_hash,
    time: t.time,
    direction: t.direction,
    counterparty: t.counterparty,
    contactName,
    amount: formatUsdt(t.amount_raw),
    amountRaw: t.amount_raw,
    feeSun: t.fee_sun,
    energyUsed: t.energy_used,
    status: t.status,
    block: t.block,
    label: t.label,
    category: t.category,
    note: t.note,
    suspicious: !!t.suspicious,
    failReason: t.fail_reason,
    tgSource: parseTgSource(t.tg_source),
    internal: !!t.internal,
    wallet: t.wallet ?? null,
  };
}

/** Сколько TRX оставить на прежнем адресе «на приёме»: на комиссию, если придут новые платежи. */
export const RECEIVE_RESERVE_SUN = 5_000_000;
/** Пропускная способность на перевод USDT (≈345 байт), если бесплатной не хватит */
const USDT_BANDWIDTH_SUN = 500_000;
/** Создание аккаунта получателя первым переводом TRX */
const ACTIVATION_SUN = 1_100_000;

export async function buildApi(d: ApiDeps): Promise<FastifyInstance> {
  const { config, store, tron } = d;
  const settings = () => {
    const limit = Number(store.getSetting('transfer_limit_usdt') ?? DEFAULT_TRANSFER_LIMIT_USDT);
    const fee = store.getSetting('fee_mode');
    return {
      transferLimitUsdt: Number.isFinite(limit) ? limit : DEFAULT_TRANSFER_LIMIT_USDT,
      feeMode: (fee === 'rent' || fee === 'burn' ? fee : 'rent') as FeeMode,
    };
  };
  /** Цена аренды или null: сбой провайдера не должен ломать баланс и отправку. */
  const rate = d.rate ?? new RateService();
  const rentQuote = async (energy: number) => (d.energy ? d.energy.quoteSun(energy).catch(() => null) : null);
  const rentBalance = async () => (d.energy?.balanceSun ? d.energy.balanceSun().catch(() => null) : null);
  /** Цена аренды, только если на балансе провайдера хватает денег: иначе Mini App предложит сжигание. */
  const affordableRentQuote = async (energy: number) => {
    const q = await rentQuote(energy);
    if (q == null) return null;
    const b = await rentBalance();
    return b != null && b < q ? null : q;
  };
  // Ошибки пишем через errSerializer: в объектах ошибок Telegram встречается токен бота.
  const app = Fastify({
    logger: { level: 'info', redact: ['req.headers.authorization'], serializers: { err: errSerializer } },
    bodyLimit: 64 * 1024,
  });

  app.get('/healthz', async () => ({ ok: true }));

  if (d.webhook) app.post(d.webhook.path, d.webhook.handler as never);

  // ---- API для Mini App: только владелец, проверка initData на каждом запросе ----
  // До регистрации маршрутов: иначе (после await register статики) обработчик не применяется к /api.
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'bad request', issues: err.issues });
    if (err instanceof TronGridError) {
      req.log.warn(err.message);
      const busy = err.status === 429;
      return reply.code(503).send({ error: busy ? 'Сеть TRON сейчас ограничивает запросы. Повторите через минуту.' : 'Сеть TRON временно недоступна. Повторите позже.' });
    }
    if (err instanceof EnergyError) {
      req.log.warn(`energy: ${err.message}`);
      return reply.code(502).send({ error: err.message });
    }
    req.log.error(err);
    return reply.code(500).send({ error: 'internal error' });
  });

  app.register(async (api) => {
    api.addHook('onRequest', async (req, reply) => {
      const h = req.headers.authorization ?? '';
      const initData = h.startsWith('tma ') ? h.slice(4) : '';
      try {
        const user = verifyInitData(initData, config.BOT_TOKEN, config.INIT_DATA_MAX_AGE_SEC);
        if (user.id !== config.OWNER_TELEGRAM_ID) throw new Error('not owner');
      } catch {
        return reply.code(401).send({ error: 'unauthorized' });
      }
    });

    api.get('/state', async () => ({
      network: config.network,
      usdtContract: config.usdtContract,
      explorerTx: config.explorerTx,
      address: store.walletAddress,
      trxLowThreshold: config.TRX_LOW_THRESHOLD,
      transferLimitUsdt: settings().transferLimitUsdt,
      walletIndex: store.walletIndex,
    }));

    // ---- свои адреса и плановая смена ----
    const walletsView = async () => {
      const now = Date.now();
      const rows = store.listWallets();
      const wallets = [];
      // По очереди: без ключа TronGrid пачка одновременных запросов упирается в лимит.
      for (const w of rows) {
        const acc = await tron.getAccount(w.address, config.usdtContract).catch(() => null);
        wallets.push({
          address: w.address, index: w.idx, status: store.walletStatus(w, now), createdAt: w.created_at,
          archivedAt: w.archived_at, receiveUntil: w.receive_until,
          usdtRaw: acc ? acc.usdtRaw.toString() : null, trxSun: acc ? acc.trxSun.toString() : null,
        });
      }
      const every = Number(store.getSetting('rotate_every_days') ?? '0');
      const active = rows.find((w) => w.address === store.walletAddress);
      return { wallets, rotateEveryDays: every, rotateDue: !!active && every > 0 && now - active.created_at >= every * 86_400_000 };
    };
    api.get('/wallets', async () => walletsView());
    api.patch('/wallets/settings', async (req) => {
      const b = z.object({ rotateEveryDays: z.number().int().min(0).max(3650) }).parse(req.body);
      store.setSetting('rotate_every_days', String(b.rotateEveryDays));
      return walletsView();
    });
    /**
     * Плановая смена: адрес следующего номера из той же сид-фразы становится текущим, прежний остаётся
     * «на приёме» receiveDays дней. Перенос средств Mini App делает следом через /sweep (подпись на телефоне).
     */
    api.post('/wallets/rotate', async (req, reply) => {
      const b = z.object({ address: z.string(), index: z.number().int().min(1).max(0x7fffffff), receiveDays: z.number().int().min(0).max(365) }).parse(req.body);
      const cur = store.walletAddress;
      if (!cur) return reply.code(409).send({ error: 'Адрес не задан' });
      if (!isTronAddress(b.address)) return reply.code(400).send({ error: 'Неверный адрес' });
      const rows = store.listWallets();
      if (rows.some((w) => w.address === b.address)) return reply.code(409).send({ error: 'Этот адрес уже был у кошелька' });
      const next = Math.max(...rows.map((w) => w.idx)) + 1;
      if (b.index !== next) return reply.code(409).send({ error: `Ожидался адрес №${next + 1}. Обновите кошелёк и повторите.` });
      store.setActiveWallet(b.address, b.index, b.receiveDays > 0 ? Date.now() + b.receiveDays * 86_400_000 : null);
      req.log.info(`wallet rotated: ${cur} -> ${b.address} (#${b.index}), receive ${b.receiveDays} d`);
      d.onAddressChanged?.(b.address).catch((e) => req.log.error(e));
      return walletsView();
    });

    /** План переноса всего со своего прежнего адреса на текущий (или с текущего перед сменой: to = null). */
    api.get('/sweep/plan', async (req, reply) => {
      const { from } = z.object({ from: z.string() }).parse(req.query);
      const w = store.getWallet(from);
      if (!w) return reply.code(404).send({ error: 'Это не адрес кошелька' });
      const active = store.walletAddress;
      const rotating = from === active;
      const to = rotating ? null : active;
      const status = rotating ? 'receiving' : store.walletStatus(w);
      const acc = await tron.getAccount(from, config.usdtContract);
      const res = await tron.getResources(from);
      const recipient = to ? await tron.getAccount(to, config.usdtContract).catch(() => null) : null;
      const toActivated = recipient ? recipient.activated : false;
      const usdt = acc.usdtRaw;
      const energy = usdt > 0n && to && toActivated
        ? await tron.estimateTransferEnergy(from, to, usdt, config.usdtContract)
        : TYPICAL_TRANSFER_ENERGY;
      const price = await tron.getEnergyPriceSun();
      const energyToBurn = Math.max(0, energy - res.energy);
      const burnFeeSun = energyToBurn * price + (res.bandwidth >= 345 ? 0 : 345 * 1000);
      const rentFeeSun = usdt > 0n && energyToBurn > 0 ? await affordableRentQuote(energyToBurn) : null;
      let keep = BigInt(status === 'receiving' ? RECEIVE_RESERVE_SUN : 0);
      if (usdt > 0n) keep += BigInt(rentFeeSun == null ? burnFeeSun : USDT_BANDWIDTH_SUN);
      const trxFee = BigInt(!toActivated ? ACTIVATION_SUN : res.bandwidth >= 270 ? 0 : 270_000);
      let move = acc.trxSun - keep - trxFee;
      if (move < 100_000n) move = 0n;
      return {
        from, to: to ?? '', usdtRaw: usdt.toString(), trxSun: acc.trxSun.toString(),
        energy, rentFeeSun, burnFeeSun, feeLimitSun: Math.max(burnFeeSun * 2, 30_000_000),
        trxMoveSun: move.toString(), keepSun: (acc.trxSun < keep ? acc.trxSun : keep).toString(), toActivated: rotating ? true : toActivated,
      };
    });

    /** Перевод с прежнего своего адреса: сервер пропускает его только на текущий адрес. */
    api.post('/sweep/broadcast', async (req, reply) => {
      const active = needAddr(reply);
      if (!active) return;
      const b = req.body as { tx?: SignedTx; kind?: unknown };
      const kind = z.enum(['usdt', 'trx']).parse(b.kind);
      const tx = b.tx as SignedTx;
      let from: string | null = null;
      let to = '';
      let amount = 0n;
      let txID = '';
      let lastErr = 'Отправитель не прежний адрес кошелька';
      for (const a of store.ownAddresses().filter((x) => x !== active)) {
        try {
          if (kind === 'usdt') {
            const v = verifySignedTransfer(tx, a, config.usdtContract);
            to = v.to; amount = v.amount; txID = v.txID;
          } else {
            const v = verifySignedTrxTransfer(tx, a);
            to = v.to; amount = v.amountSun; txID = v.txID;
          }
          from = a;
          break;
        } catch (e) {
          const m = (e as Error).message;
          if (m !== 'Отправитель не наш адрес') { lastErr = m; break; }
        }
      }
      if (!from) return reply.code(400).send({ error: lastErr });
      if (to !== active) return reply.code(400).send({ error: 'Перенос со старого адреса возможен только на текущий адрес кошелька' });
      const r = await tron.broadcast(tx);
      if (!r.ok) return reply.code(502).send({ error: r.message ?? 'broadcast failed' });
      if (kind === 'usdt') {
        store.insertTx({
          tx_hash: txID, time: Date.now(), direction: 'out', counterparty: to, amount_raw: amount.toString(),
          fee_sun: null, energy_used: null, status: 'pending', block: null, suspicious: 0,
          wallet: from, internal: 1, note: INTERNAL_NOTE,
        });
      }
      req.log.info(`sweep ${kind} ${txID}: ${amount} from ${from} -> ${to}`);
      return { txID };
    });

    /** Курс USDT → RUB для подписей «≈ … ₽». */
    api.get('/rate', async (req, reply) => {
      try {
        const r = await rate.get();
        return { usdtRub: r.usdtRub, updatedAt: r.updatedAt };
      } catch (e) {
        req.log.warn(`rate: ${(e as Error).message}`);
        return reply.code(503).send({ error: 'Курс рубля сейчас недоступен' });
      }
    });

    /** Лимит перевода (выше — дополнительная проверка) и способ оплаты комиссии. */
    api.get('/settings', async () => settings());
    api.patch('/settings', async (req) => {
      const b = z.object({
        transferLimitUsdt: z.number().min(0).max(1e12).optional(),
        feeMode: z.enum(['rent', 'burn']).optional(),
      }).parse(req.body);
      if (b.transferLimitUsdt !== undefined) store.setSetting('transfer_limit_usdt', String(b.transferLimitUsdt));
      if (b.feeMode !== undefined) store.setSetting('fee_mode', b.feeMode);
      return settings();
    });

    /** Арендовать энергию на свой адрес перед подписью перевода. */
    api.post('/energy/rent', async (req, reply) => {
      const a = needAddr(reply);
      if (!a) return;
      const { energy, from } = z.object({ energy: z.number().int().positive().max(1_000_000), from: z.string().optional() }).parse(req.body);
      // Перенос со старого адреса: энергия нужна ему, а не текущему.
      const target = from ?? a;
      if (from && !store.ownAddresses().includes(from)) return reply.code(400).send({ error: 'Это не адрес кошелька' });
      if (!d.energy) return reply.code(501).send({ error: 'Аренда энергии не подключена. Выберите «Сжечь TRX».' });
      // Энергия уже есть (например, повтор после сбоя): второй раз не арендуем и не платим.
      const have = (await tron.getResources(target)).energy;
      if (have >= energy) return { ok: true, priceSun: 0 };
      const r = await d.energy.rent(target, energy - have);
      return { ok: true, priceSun: r.priceSun };
    });

    api.post('/wallet', async (req, reply) => {
      const body = z.object({ address: z.string(), replace: z.boolean().optional(), index: z.number().int().min(0).max(0x7fffffff).optional() }).parse(req.body);
      if (!isTronAddress(body.address)) return reply.code(400).send({ error: 'Неверный адрес' });
      const cur = store.walletAddress;
      if (cur && cur !== body.address && !body.replace) {
        return reply.code(409).send({ error: 'Уже задан другой адрес', current: cur });
      }
      if (cur === body.address) return { address: body.address };
      // Замена адреса (новая сид-фраза): прежний сразу закрыт, без приёма.
      store.setActiveWallet(body.address, body.index ?? 0, null);
      d.onAddressChanged?.(body.address).catch((e) => req.log.error(e));
      return { address: body.address };
    });

    const needAddr = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
      const a = store.walletAddress;
      if (!a) reply.code(409).send({ error: 'Адрес не задан' });
      return a;
    };

    api.get('/balance', async (_req, reply) => {
      const a = needAddr(reply);
      if (!a) return;
      const v = await getBalanceView(tron, a, config.usdtContract);
      const rentFeeSun = await rentQuote(TYPICAL_TRANSFER_ENERGY);
      // Аренду оплачивает предоплаченный баланс провайдера, а не TRX кошелька.
      const rentBalanceSun = rentFeeSun ? await rentBalance() : null;
      return {
        ...v,
        rentFeeSun,
        rentBalanceSun,
        transfersLeftRent: rentFeeSun ? Math.floor((rentBalanceSun ?? Number(v.trxSun)) / rentFeeSun) : null,
        // Сообщения бота, которые не удаётся доставить дольше двух минут: Mini App покажет предупреждение.
        undeliveredNotices: store.outboxStuck(2 * 60_000),
      };
    });

    api.get('/transactions', async (req) => {
      const q = z
        .object({
          direction: z.enum(['in', 'out']).optional(),
          from: z.coerce.number().optional(),
          to: z.coerce.number().optional(),
          q: z.string().max(100).optional(),
          uncommented: z.enum(['1', 'true']).transform(() => true).optional(),
          limit: z.coerce.number().int().min(1).max(500).default(50),
          offset: z.coerce.number().int().min(0).default(0),
        })
        .parse(req.query);
      return store.listTx(q).map((t) => txView(t, store.contactName(t.counterparty)));
    });

    api.patch('/transactions/:hash', async (req, reply) => {
      const { hash } = z.object({ hash: z.string().regex(/^[0-9a-f]{64}$/) }).parse(req.params);
      const s = z.string().max(200).nullable().optional();
      const body = z.object({ label: s, category: s, note: s }).parse(req.body);
      if (!store.updateTxNotes(hash, body)) return reply.code(404).send({ error: 'not found' });
      return txView(store.getTx(hash)!, store.contactName(store.getTx(hash)!.counterparty));
    });

    /** Переслать в «Избранное» сообщение, из которого взят адрес этой транзакции. */
    api.post('/transactions/:hash/tg-forward', async (req, reply) => {
      const { hash } = z.object({ hash: z.string().regex(/^[0-9a-f]{64}$/) }).parse(req.params);
      const src = parseTgSource(store.getTx(hash)?.tg_source);
      if (!src) return reply.code(404).send({ error: 'У этой транзакции нет сообщения-источника' });
      if (!d.tg || !d.tg.configured) return reply.code(409).send({ error: 'Telegram не подключён' });
      await d.tg.forwardToSaved(src.peerId, src.messageId);
      return { ok: true };
    });

    api.get('/contacts', async () => store.listContacts());
    api.post('/contacts', async (req, reply) => {
      const b = z.object({
        address: z.string(),
        name: z.string().trim().min(1).max(64),
        label: z.string().trim().max(32).nullable().optional(),
        trusted: z.boolean().optional(),
      }).parse(req.body);
      if (!isTronAddress(b.address)) return reply.code(400).send({ error: 'Неверный адрес' });
      store.upsertContact(b.address, b.name, { label: b.label === '' ? null : b.label, trusted: b.trusted });
      return { ok: true };
    });
    api.delete('/contacts/:address', async (req) => {
      const { address } = req.params as { address: string };
      store.deleteContact(address);
      return { ok: true };
    });

    /** Параметры блока для локальной сборки транзакции в Mini App. */
    api.get('/ref-block', async () => tron.getRefBlock());

    /** Проверки перед отправкой: новый ли адрес, контракт ли, хватит ли TRX, примерная комиссия. */
    api.get('/precheck', async (req, reply) => {
      const a = needAddr(reply);
      if (!a) return;
      const q = z.object({ to: z.string(), amount: z.string().regex(/^\d+$/) }).parse(req.query);
      if (!isTronAddress(q.to)) return reply.code(400).send({ error: 'Неверный адрес получателя' });
      if (q.to === a) return reply.code(400).send({ error: 'Это ваш собственный адрес' });
      if (store.ownAddresses().includes(q.to)) return reply.code(400).send({ error: 'Это ваш прежний адрес. Перенос с него на текущий — в разделе «Адреса кошелька».' });
      // По очереди, а не разом: без ключа TronGrid пачка одновременных запросов упирается в лимит.
      const energy = await tron.estimateTransferEnergy(a, q.to, BigInt(q.amount), config.usdtContract);
      const price = await tron.getEnergyPriceSun();
      const res = await tron.getResources(a);
      const acc = await tron.getAccount(a, config.usdtContract);
      // Данные получателя нужны только для подсказки о цене: их сбой не должен мешать отправке.
      const recipient = await tron.getAccount(q.to, config.usdtContract).catch(() => null);
      const energyToBurn = Math.max(0, energy - res.energy);
      const bandwidthSun = res.bandwidth >= 345 ? 0 : 345 * 1000;
      const feeSun = energyToBurn * price + bandwidthSun;
      return {
        energy,
        feeSun,
        feeLimitSun: Math.max(feeSun * 2, 30_000_000),
        trxSun: acc.trxSun.toString(),
        usdtRaw: acc.usdtRaw.toString(),
        enoughTrx: acc.trxSun >= BigInt(feeSun),
        enoughUsdt: acc.usdtRaw >= BigInt(q.amount),
        newRecipient: !store.hasSentTo(q.to),
        recipientActivated: recipient ? recipient.activated : true,
        contactName: store.contactName(q.to),
        // Своей энергии уже хватает: арендовать нечего.
        rentFeeSun: energyToBurn > 0 ? await affordableRentQuote(energyToBurn) : null,
        trusted: store.isTrusted(q.to),
        similarTo: findSimilar(q.to, store.knownAddresses()),
      };
    });

    /** Приём подписанной в Mini App транзакции: проверка и отправка в сеть. */
    api.post('/broadcast', async (req, reply) => {
      const a = needAddr(reply);
      if (!a) return;
      const body = req.body as { tx?: SignedTx; source?: { peerId?: unknown; messageId?: unknown } };
      const tx = body.tx;
      let v;
      try {
        v = verifySignedTransfer(tx as SignedTx, a, config.usdtContract);
      } catch (e) {
        return reply.code(400).send({ error: (e as Error).message });
      }
      const r = await tron.broadcast(tx!);
      if (!r.ok) return reply.code(502).send({ error: r.message ?? 'broadcast failed' });
      store.insertTx({
        tx_hash: v.txID,
        time: Date.now(),
        direction: 'out',
        counterparty: v.to,
        amount_raw: v.amount.toString(),
        fee_sun: null,
        energy_used: null,
        status: 'pending',
        block: null,
        suspicious: 0,
      });
      // Адрес взят из переписки: сохраняем ссылку на сообщение, если оно правда содержит этот адрес.
      const src = z.object({ peerId: z.string().regex(/^\d{1,20}$/), messageId: z.number().int().positive() }).safeParse(body.source);
      if (src.success && d.tg?.configured) {
        try {
          const s = await d.tg.messageSource(src.data.peerId, src.data.messageId, v.to);
          if (s) store.setTxSource(v.txID, s);
        } catch (e) {
          req.log.warn(`tg source: ${(e as Error).message}`);
        }
      }
      return { txID: v.txID };
    });

    // ---- перевод TRX (например, пополнить баланс сервиса аренды энергии) ----
    /** Байты простого перевода TRX: бесплатной пропускной способности (600 в сутки) обычно хватает. */
    const TRX_TRANSFER_BYTES = 270;
    /** Проверки перед отправкой TRX: комиссия, активирован ли получатель, хватит ли баланса. */
    api.get('/trx/precheck', async (req, reply) => {
      const a = needAddr(reply);
      if (!a) return;
      const q = z.object({ to: z.string(), amount: z.string().regex(/^\d+$/) }).parse(req.query);
      if (!isTronAddress(q.to)) return reply.code(400).send({ error: 'Неверный адрес получателя' });
      if (q.to === a) return reply.code(400).send({ error: 'Это ваш собственный адрес' });
      if (q.to === config.usdtContract) return reply.code(400).send({ error: 'Это адрес контракта USDT, а не кошелька. Перевод туда потеряется.' });
      const res = await tron.getResources(a);
      const acc = await tron.getAccount(a, config.usdtContract);
      const recipient = await tron.getAccount(q.to, config.usdtContract).catch(() => null);
      const recipientActivated = recipient ? recipient.activated : true;
      // Новый адрес: 1 TRX за создание аккаунта + 0.1 TRX; иначе только пропускная способность, если своей нет.
      const feeSun = recipientActivated ? (res.bandwidth >= TRX_TRANSFER_BYTES ? 0 : TRX_TRANSFER_BYTES * 1000) : 1_100_000;
      return {
        feeSun,
        trxSun: acc.trxSun.toString(),
        enough: acc.trxSun >= BigInt(q.amount) + BigInt(feeSun),
        recipientActivated,
        contactName: store.contactName(q.to),
        trusted: store.isTrusted(q.to),
        similarTo: findSimilar(q.to, store.knownAddresses()),
      };
    });

    /** Приём подписанного в Mini App перевода TRX: проверка и отправка в сеть. В историю USDT не попадает. */
    api.post('/trx/broadcast', async (req, reply) => {
      const a = needAddr(reply);
      if (!a) return;
      const tx = (req.body as { tx?: SignedTx }).tx;
      let v;
      try {
        v = verifySignedTrxTransfer(tx as SignedTx, a);
      } catch (e) {
        return reply.code(400).send({ error: (e as Error).message });
      }
      const r = await tron.broadcast(tx!);
      if (!r.ok) return reply.code(502).send({ error: r.message ?? 'broadcast failed' });
      req.log.info(`trx transfer ${v.txID}: ${v.amountSun} sun -> ${v.to}`);
      return { txID: v.txID };
    });

    api.get('/trx/status/:hash', async (req) => {
      const { hash } = z.object({ hash: z.string().regex(/^[0-9a-f]{64}$/) }).parse(req.params);
      const info = await tron.getTxInfo(hash);
      if (!info.found) return { status: 'pending' };
      return { status: info.success ? 'confirmed' : 'failed', failReason: info.failReason ?? null, feeSun: info.feeSun ?? null };
    });

    /** Статус транзакции прямо из сети (быстрее, чем ждать наблюдателя). */
    api.get('/tx-status/:hash', async (req, reply) => {
      const { hash } = z.object({ hash: z.string().regex(/^[0-9a-f]{64}$/) }).parse(req.params);
      const row = store.getTx(hash);
      if (!row) return reply.code(404).send({ error: 'not found' });
      if (row.status !== 'pending') return { status: row.status, failReason: row.fail_reason, feeSun: row.fee_sun };
      const info = await tron.getTxInfo(hash);
      if (!info.found) return { status: 'pending' };
      // статус в базе обновит наблюдатель (он же пришлёт уведомление), здесь только отвечаем
      return { status: info.success ? 'confirmed' : 'failed', failReason: info.failReason ?? null, feeSun: info.feeSun ?? null };
    });

    // ---- последние собеседники в Telegram ----
    const needTg = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
      if (!d.tg || !d.tg.configured) { reply.code(409).send({ error: 'Telegram не подключён' }); return null; }
      return d.tg;
    };
    api.get('/tg/status', async () => ({ connected: !!d.tg?.configured }));
    api.get('/tg/recent', async (_req, reply) => {
      const tg = needTg(reply);
      if (!tg) return;
      return tg.recent(5);
    });
    api.get('/tg/suggest/:id', async (req, reply) => {
      const tg = needTg(reply);
      if (!tg) return;
      const { id } = z.object({ id: z.string().regex(/^\d{1,20}$/) }).parse(req.params);
      const list = await tg.suggestions(id, store.ownAddresses());
      return list.map((s) => ({ ...s, contactName: store.contactName(s.address), sentBefore: store.hasSentTo(s.address) }));
    });
    api.post('/tg/send-address', async (req, reply) => {
      const tg = needTg(reply);
      if (!tg) return;
      const { id } = z.object({ id: z.string().regex(/^\d{1,20}$/) }).parse(req.body);
      const own = store.walletAddress;
      if (!own) return reply.code(409).send({ error: 'Адрес не задан' });
      await tg.sendAddress(id, own, config.network);
      return { ok: true };
    });

    /** После тестового перевода: «Проверь тест 11 USDT» собеседнику, которому платим. */
    api.post('/tg/test-notice', async (req, reply) => {
      const tg = needTg(reply);
      if (!tg) return;
      const b = z.object({ id: z.string().regex(/^\d{1,20}$/), txId: z.string().regex(/^[0-9a-f]{64}$/) }).parse(req.body);
      const tx = store.getTx(b.txId);
      if (!tx || tx.direction !== 'out' || tx.status === 'failed') return reply.code(404).send({ error: 'Тестовый перевод не найден' });
      const text = testNoticeText(tx.amount_raw);
      await tg.sendText(b.id, text);
      return { ok: true, text };
    });

    /**
     * После перевода: собеседнику от имени владельца уходит «Отправил N USDT» и ссылка Tronscan на итоговую транзакцию.
     * При переводе с тестом сумма считается вместе с тестовыми 11 USDT (testTxId).
     */
    api.post('/tg/tx-link', async (req, reply) => {
      const tg = needTg(reply);
      if (!tg) return;
      const hex = z.string().regex(/^[0-9a-f]{64}$/);
      const b = z.object({ id: z.string().regex(/^\d{1,20}$/), txId: hex, testTxId: hex.optional() }).parse(req.body);
      const tx = store.getTx(b.txId);
      if (!tx || tx.direction !== 'out' || tx.status === 'failed') return reply.code(404).send({ error: 'Перевод не найден' });
      let total = BigInt(tx.amount_raw);
      if (b.testTxId && b.testTxId !== b.txId) {
        const t = store.getTx(b.testTxId);
        if (t && t.direction === 'out' && t.status !== 'failed' && t.counterparty === tx.counterparty) total += BigInt(t.amount_raw);
      }
      const text = txLinkText(total, config.explorerTx + tx.tx_hash);
      await tg.sendText(b.id, text);
      return { ok: true, text };
    });

    api.get('/export', async (req, reply) => {
      const q = z.object({ format: z.enum(['csv', 'xlsx']).default('csv'), period: z.enum(['month', 'year', 'all']).default('all') }).parse(req.query);
      const r = periodRange(q.period);
      const txs = store.listTx({ from: r.from, to: r.to, limit: 1_000_000 });
      const name = (x: string) => store.contactName(x);
      reply.header('content-disposition', `attachment; filename="usdt-${r.label}.${q.format}"`);
      if (q.format === 'csv') return reply.type('text/csv; charset=utf-8').send(toCsv(txs, config.explorerTx, name));
      return reply
        .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .send(await toXlsx(txs, config.explorerTx, name));
    });

    /** Выгрузка в чат с ботом: скачивание файлов внутри Telegram WebView ненадёжно. */
    api.post('/export/send', async (req, reply) => {
      const b = z.object({ format: z.enum(['csv', 'xlsx']), period: z.enum(['month', 'year', 'all']) }).parse(req.body);
      if (!d.sendDocument) return reply.code(501).send({ error: 'not available' });
      const r = periodRange(b.period);
      const txs = store.listTx({ from: r.from, to: r.to, limit: 1_000_000 });
      const name = (x: string) => store.contactName(x);
      const file = b.format === 'csv' ? Buffer.from(toCsv(txs, config.explorerTx, name), 'utf8') : await toXlsx(txs, config.explorerTx, name);
      await d.sendDocument(file, `usdt-${r.label}.${b.format}`, `Операций: ${txs.length} (${r.label})`);
      return { ok: true };
    });
  }, { prefix: '/api' });

  // ---- статика Mini App ----
  const dist = resolve(config.MINIAPP_DIST);
  if (existsSync(dist)) {
    await app.register(fastifyStatic, { root: dist, index: ['index.html'] });
  } else {
    app.get('/', async () => 'Mini App ещё не собрана (npm run build -w miniapp).');
  }


  // Mini App открывается в iframe Telegram Web, поэтому X-Frame-Options не ставим;
  // поэтому ограничиваемся базовыми заголовками.
  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
  });

  return app;
}

/** Известный адрес, на который похож `addr` (совпадают начало и конец, середина другая): возможна подмена. */
export function findSimilar<T extends { address: string }>(addr: string, known: T[]): T | null {
  if (known.some((k) => k.address === addr)) return null;
  return known.find((k) => looksLikeAddress(addr, k.address)) ?? null;
}

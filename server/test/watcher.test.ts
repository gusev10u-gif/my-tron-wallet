import { describe, expect, it, vi } from 'vitest';
import { Store } from '../src/db.js';
import { DELAY_NOTE_MS, OUTBOX_TTL_MS, Watcher, rescanSuspicious } from '../src/watcher.js';
import type { TronClient, Trc20Transfer } from '../src/tron.js';
import { toCsv, totals } from '../src/export.js';

const USDT = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';
const ME = 'TMeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeAA';
const FRIEND = 'TFrnd' + 'X'.repeat(25) + 'kzQ9';
const FAKE = 'TFrnd' + 'Y'.repeat(25) + 'kzQ9';
const h = (n: number) => n.toString(16).padStart(64, '0');

function fakeTron(transfers: Trc20Transfer[], trxSun = 100_000_000n) {
  return {
    getTrc20Transfers: vi.fn(async (_a: string, _c: string, min: number) => transfers.filter((t) => t.block_timestamp >= min)),
    getTxInfo: vi.fn(async () => ({ found: true, blockNumber: 7, blockTimestamp: 2000, feeSun: 6_850_000, energyUsage: 64_285, success: true })),
    getAccount: vi.fn(async () => ({ activated: true, trxSun, usdtRaw: 1n })),
  } as unknown as TronClient;
}

describe('Watcher', () => {
  it('imports history silently, then notifies about new incoming and flags poisoning', async () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', ME);
    const transfers: Trc20Transfer[] = [
      { transaction_id: h(1), block_timestamp: 1000, from: FRIEND, to: ME, value: '250000000' },
      { transaction_id: h(2), block_timestamp: 1500, from: ME, to: FRIEND, value: '100000000' },
      { transaction_id: h(9), block_timestamp: 1600, from: FRIEND, to: ME, value: '1', token_info: { address: 'TFakeTokenXXXXXXXXXXXXXXXXXXXXXXXX' } },
    ];
    const tron = fakeTron(transfers);
    const notify = vi.fn(async () => undefined);
    const w = new Watcher({ store, tron, usdtContract: USDT, trxLowThresholdSun: 15_000_000n, notify });

    await w.tick();
    expect(store.listTx()).toHaveLength(2);
    expect(notify).not.toHaveBeenCalled();
    const out = store.getTx(h(2))!;
    expect(out.fee_sun).toBe(6_850_000);
    expect(out.energy_used).toBe(64_285);

    transfers.push(
      { transaction_id: h(3), block_timestamp: 3000, from: FRIEND, to: ME, value: '5000000' },
      { transaction_id: h(4), block_timestamp: 3001, from: FAKE, to: ME, value: '10000' },
    );
    await w.tick();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(store.getTx(h(3))!.suspicious).toBe(0);
    expect(store.getTx(h(4))!.suspicious).toBe(1);
    expect((notify.mock.calls[1] as unknown as [string])[0]).toContain('подмену адреса');

    // повторный опрос ничего не дублирует
    await w.tick();
    expect(store.listTx()).toHaveLength(4);
    expect(notify).toHaveBeenCalledTimes(2);

    const t = totals(store.listTx());
    expect(t.inRaw).toBe(255_000_000n); // подозрительный не считается
    expect(t.outRaw).toBe(100_000_000n);
    const csv = toCsv(store.listTx(), 'https://nile.tronscan.org/#/transaction/', () => null);
    expect(csv).toContain('Итого получено,255.00');
  });

  it('confirms pending outgoing and warns about low TRX once', async () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', ME);
    store.setSetting(`cursor:${ME}`, '0');
    store.insertTx({ tx_hash: h(5), time: Date.now(), direction: 'out', counterparty: FRIEND, amount_raw: '1000000', fee_sun: null, energy_used: null, status: 'pending', block: null, suspicious: 0 });
    const notify = vi.fn(async () => undefined);
    const w = new Watcher({ store, tron: fakeTron([], 3_000_000n), usdtContract: USDT, trxLowThresholdSun: 15_000_000n, notify });
    await w.tick();
    expect(store.getTx(h(5))!.status).toBe('confirmed');
    expect(notify.mock.calls.map((c) => (c as unknown as [string])[0]).join('\n')).toMatch(/Отправлено[\s\S]*TRX/);
    await w.tick();
    const trxWarnings = notify.mock.calls.filter((c) => (c as unknown as [string])[0].includes('⛽'));
    expect(trxWarnings).toHaveLength(1);
  });
});

// ---- очередь уведомлений: ни один сбой не должен оставить владельца без сообщения ----

const texts = (notify: { mock: { calls: unknown[][] } }) => notify.mock.calls.map((c) => String(c[0]));

/** Кошелёк, у которого история уже загружена (cursor задан), и управляемые часы. */
function live(transfers: Trc20Transfer[], opts: { notify?: ReturnType<typeof vi.fn>; trxSun?: bigint } = {}) {
  const store = new Store(':memory:');
  store.setSetting('wallet_address', ME);
  store.setSetting(`cursor:${ME}`, '0');
  const clock = { t: 1_800_000_000_000 };
  const tron = fakeTron(transfers, opts.trxSun);
  const notify = opts.notify ?? vi.fn(async () => undefined);
  const log = vi.fn();
  const w = new Watcher({ store, tron, usdtContract: USDT, trxLowThresholdSun: 15_000_000n, notify: notify as never, log, now: () => clock.t });
  return { store, tron, notify, log, w, clock };
}

describe('очередь уведомлений', () => {
  it('сбой отправки не теряет сообщение: оно уходит на следующем проходе, операция при этом уже в истории', async () => {
    let fail = true;
    const notify = vi.fn(async () => { if (fail) throw new Error('Network request for sendMessage failed!'); });
    const { store, w, log, clock } = live([{ transaction_id: h(21), block_timestamp: 5000, from: FRIEND, to: ME, value: '200000000' }], { notify });

    await w.tick();
    expect(store.getTx(h(21))).not.toBeNull();
    expect(store.outboxPending()).toHaveLength(1);
    expect(store.outboxPending()[0]).toMatchObject({ tx_hash: h(21), attempts: 1 });
    expect(log).toHaveBeenCalledTimes(1);

    clock.t += 20_000;
    await w.tick(); // всё ещё нет связи: в журнал второй раз не пишем
    expect(store.outboxPending()[0]!.attempts).toBe(2);
    expect(log).toHaveBeenCalledTimes(1);

    fail = false;
    clock.t += 20_000;
    await w.tick();
    expect(store.outboxPending()).toHaveLength(0);
    const sent = notify.mock.calls.at(-1) as unknown as [string, { txHash: string }];
    expect(sent[0]).toContain('Получено 200.00 USDT');
    expect(sent[0]).not.toContain('задержалось'); // 40 секунд задержкой не считаем
    expect(sent[1]).toEqual({ txHash: h(21) });

    clock.t += 20_000;
    await w.tick(); // повторно не шлём
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it('сообщение, ушедшее с опозданием, говорит об этом; через двое суток снимается с очереди', async () => {
    let fail = true;
    const notify = vi.fn(async () => { if (fail) throw new Error('offline'); });
    const { store, w, clock } = live([{ transaction_id: h(22), block_timestamp: 5000, from: FRIEND, to: ME, value: '7000000' }], { notify });
    await w.tick();
    clock.t += DELAY_NOTE_MS + 13 * 60_000;
    fail = false;
    await w.tick();
    expect(texts(notify).at(-1)).toMatch(/Получено 7\.00 USDT[\s\S]*задержалось на 15 мин/);

    store.outboxAdd('старое сообщение', null, clock.t - OUTBOX_TTL_MS - 1);
    const before = notify.mock.calls.length;
    await w.tick();
    expect(store.outboxPending()).toHaveLength(0);
    expect(notify.mock.calls.length).toBe(before); // просроченное не отправляем
  });

  it('отказ Telegram по одному сообщению не задерживает остальные', async () => {
    const refused = Object.assign(new Error("Call to 'sendMessage' failed! (400: Bad Request: message is too long)"), { error_code: 400 });
    const notify = vi.fn(async (text: string) => { if (text.startsWith('плохое')) throw refused; });
    const { store, w, clock } = live([], { notify });
    store.outboxAdd('плохое сообщение', null, clock.t);
    store.outboxAdd('хорошее сообщение', null, clock.t);
    await w.tick();
    expect(texts(notify)).toContain('хорошее сообщение');
    expect(store.outboxPending().map((r) => r.text)).toEqual(['плохое сообщение']);
    // после трёх отказов подряд повторяем его раз в 10 минут, а не на каждом проходе
    await w.tick();
    await w.tick();
    const attempts = notify.mock.calls.length;
    clock.t += 20_000;
    await w.tick();
    expect(notify.mock.calls.length).toBe(attempts);
    clock.t += 10 * 60_000;
    await w.tick();
    expect(notify.mock.calls.length).toBe(attempts + 1);
  });

  it('сбой сети TRON не мешает отправить то, что уже в очереди, и повторяющийся сбой пишется в журнал один раз', async () => {
    const { store, tron, notify, log, w, clock } = live([]);
    (tron.getTrc20Transfers as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('TronGrid /v1/accounts: HTTP 429'));
    (tron.getAccount as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('TronGrid /v1/accounts: HTTP 429'));
    store.outboxAdd('✅ Отправлено 11.00 USDT', h(30), clock.t);
    await w.tick();
    expect(texts(notify)).toEqual(['✅ Отправлено 11.00 USDT']);
    expect(w.lastSyncAt).toBeNull();
    await w.tick();
    expect(log).toHaveBeenCalledTimes(2); // по одной записи на шаг, без повторов
    (tron.getTrc20Transfers as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await w.tick();
    expect(w.lastSyncAt).toBe(clock.t);
    expect(log.mock.calls.at(-1)![0]).toContain('снова работает');
  });

  it('сообщение «Отправлено» с комиссией приходит, даже если перевод уже виден в списке переводов', async () => {
    const { store, notify, w, clock } = live([]);
    store.insertTx({ tx_hash: h(31), time: clock.t, direction: 'out', counterparty: FRIEND, amount_raw: '169989000000', fee_sun: null, energy_used: null, status: 'pending', block: null, suspicious: 0 });
    // перевод попал в список подтверждённых раньше, чем дошла очередь до проверки статуса
    (w as unknown as { d: { tron: TronClient } }).d.tron.getTrc20Transfers = vi.fn(async () => [
      { transaction_id: h(31), block_timestamp: clock.t - 60_000, from: ME, to: FRIEND, value: '169989000000' },
    ]) as never;
    await w.tick();
    expect(store.getTx(h(31))).toMatchObject({ status: 'confirmed', fee_sun: 6_850_000 });
    expect(texts(notify)).toEqual([expect.stringMatching(/Отправлено 169989\.00 USDT[\s\S]*Комиссия: 6\.85 TRX/)]);
  });

  it('если детали исходящего недоступны дольше 10 минут, подтверждение берётся из списка переводов', async () => {
    const { store, tron, notify, w, clock } = live([]);
    store.insertTx({ tx_hash: h(32), time: clock.t - 11 * 60_000, direction: 'out', counterparty: FRIEND, amount_raw: '50000000', fee_sun: null, energy_used: null, status: 'pending', block: null, suspicious: 0 });
    (tron.getTxInfo as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('TronGrid /wallet/gettransactioninfobyid: HTTP 503'));
    (tron.getTrc20Transfers as ReturnType<typeof vi.fn>).mockResolvedValue([
      { transaction_id: h(32), block_timestamp: clock.t - 11 * 60_000, from: ME, to: FRIEND, value: '50000000' },
    ]);
    await w.tick();
    expect(store.getTx(h(32))!.status).toBe('confirmed');
    expect(texts(notify)).toEqual([expect.stringContaining('Отправлено 50.00 USDT')]);
  });

  it('перевод, который индексатор отдал с опозданием (время раньше границы), всё равно попадает в историю и в уведомления', async () => {
    const transfers: Trc20Transfer[] = [{ transaction_id: h(41), block_timestamp: 1_000_000, from: FRIEND, to: ME, value: '1000000' }];
    const { store, notify, w } = live(transfers);
    await w.tick();
    expect(store.getSetting(`cursor:${ME}`)).toBe('1000001');
    transfers.unshift({ transaction_id: h(40), block_timestamp: 940_000, from: FRIEND, to: ME, value: '2000000' });
    await w.tick();
    expect(store.getTx(h(40))).not.toBeNull();
    expect(texts(notify).join('\n')).toContain('Получено 2.00 USDT');
    expect(store.getSetting(`cursor:${ME}`)).toBe('1000001'); // граница назад не сдвигается
    await w.tick();
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('предупреждение о нехватке TRX тоже идёт через очередь и не теряется', async () => {
    let fail = true;
    const notify = vi.fn(async () => { if (fail) throw new Error('offline'); });
    const { store, w } = live([], { notify, trxSun: 3_000_000n });
    await w.tick();
    expect(store.getSetting('trx_low_warned')).toBe('1');
    fail = false;
    await w.tick();
    expect(texts(notify).filter((t) => t.includes('⛽'))).toHaveLength(2); // неудачная попытка и доставка
    expect(store.outboxPending()).toHaveLength(0);
    await w.tick();
    expect(notify).toHaveBeenCalledTimes(2);
  });
});

// ---- подмена адреса: случай из боевого журнала ----

// Настоящий получатель и подделка: совпадают первые 4 символа и последние 6, как было на самом деле.
const PAYEE = 'TYHF3C' + 'a'.repeat(22) + '8yVTte';
const POISON = 'TYHFyU' + 'b'.repeat(22) + '8yVTte';
const PAYER = 'TL47U4' + 'c'.repeat(22) + 'kdhLo1';

describe('подмена адреса', () => {
  it('мелочь с адреса-двойника через секунды после перевода помечается и объясняется; обычный платёж нет', async () => {
    const { store, notify, w, clock } = live([]);
    // тест 11 USDT ушёл, перевод ещё не подтверждён сетью
    store.insertTx({ tx_hash: h(50), time: clock.t, direction: 'out', counterparty: PAYEE, amount_raw: '11000000', fee_sun: null, energy_used: null, status: 'pending', block: null, suspicious: 0 });
    (w as unknown as { d: { tron: TronClient } }).d.tron.getTrc20Transfers = vi.fn(async () => [
      { transaction_id: h(51), block_timestamp: clock.t + 9_000, from: POISON, to: ME, value: '1100000' },
      { transaction_id: h(52), block_timestamp: clock.t + 60_000, from: PAYER, to: ME, value: '171500000000' },
    ]) as never;
    await w.tick();
    expect(store.getTx(h(51))!.suspicious).toBe(1);
    expect(store.getTx(h(52))!.suspicious).toBe(0);
    const warn = texts(notify).find((t) => t.includes('подмену адреса'))!;
    expect(warn).toContain('1.10 USDT');
    expect(warn).toContain('адрес, на который вы переводили');
    // в сообщении видно, чем адреса отличаются
    expect(warn).toMatch(/Подделка: TYHFyU…b+8yVTte/);
    expect(warn).toMatch(/Настоящий: TYHF3C…a+8yVTte/);
    expect(texts(notify).some((t) => t.startsWith('⬇️ Получено 171500.00 USDT'))).toBe(true);
    expect(store.listTx({ uncommented: true }).map((t) => t.tx_hash)).not.toContain(h(51)); // комментарий к приманке не требуем
  });

  it('перепроверка старой истории помечает пропущенные подделки один раз и не трогает настоящие платежи', async () => {
    const store = new Store(':memory:');
    store.setSetting('wallet_address', ME);
    const ins = (n: number, time: number, direction: 'in' | 'out', counterparty: string, amount: string) =>
      store.insertTx({ tx_hash: h(n), time, direction, counterparty, amount_raw: amount, fee_sun: null, energy_used: null, status: 'confirmed', block: null, suspicious: 0 });
    ins(60, 1000, 'in', PAYER, '17400000000'); // настоящий крупный платёж
    ins(61, 2000, 'out', PAYEE, '11000000'); // тест получателю
    ins(62, 2009, 'in', POISON, '1100000'); // подделка под получателя через 9 секунд
    ins(63, 3000, 'out', PAYEE, '169989000000');
    // раньше, чем появился похожий знакомый адрес: тогда это подделкой быть не могло
    ins(64, 500, 'in', 'TYHF3C' + 'd'.repeat(22) + '8yVTte', '1000000');

    const summary = rescanSuspicious(store)!;
    expect(store.getTx(h(62))!.suspicious).toBe(1);
    expect(store.getTx(h(60))!.suspicious).toBe(0);
    expect(store.getTx(h(64))!.suspicious).toBe(0);
    expect(summary).toContain('Похожи на подмену адреса: 1');
    expect(summary).toContain('1.10 USDT');
    expect(summary).toContain('USDT на эти адреса с этого кошелька не уходили');
    expect(rescanSuspicious(store)).toBeNull(); // второй раз не сообщаем

    // адрес, на который владелец сам переводил, подделкой не считаем, даже если он похож на другой знакомый
    const twin = 'TYHF3C' + 'e'.repeat(22) + '8yVTte';
    ins(70, 4000, 'out', twin, '5000000');
    ins(71, 5000, 'in', twin, '1000000');
    expect(rescanSuspicious(store)).toBeNull();
    expect(store.getTx(h(71))!.suspicious).toBe(0);
  });
});

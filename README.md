# Личный USDT-кошелёк в Telegram (TRON)

Личный некастодиальный кошелёк USDT TRC20 для одного владельца: Telegram-бот + Mini App.
ТЗ: v0.2 (документ в проекте Claude).

**Сейчас в репозитории — этап 1a: сервис и бот.** Mini App (создание адреса, PIN, подпись и отправка) — следующий шаг.

## Что умеет бот

| Команда | Что делает |
|---|---|
| `/start` | Приветствие, кнопка «Открыть кошелёк» |
| `/address T…` | Задать публичный адрес для наблюдения (до появления Mini App) |
| `/balance` | USDT и TRX, на сколько переводов хватит TRX |
| `/receive` | Адрес текстом и QR-кодом |
| `/send` | Кнопка в Mini App (бот ничего не подписывает) |
| `/history` | 10 последних операций |
| `/export` | CSV или xlsx за месяц / год / всё время |
| `/contacts`, `/contact T… Имя` | Контакты (доверенные адреса) |

Уведомления: входящий USDT (с кнопками «Добавить метку» и Tronscan), исходящий подтверждён или не прошёл,
TRX заканчивается, подозрительный перевод с похожего адреса (address poisoning).

## Принципы безопасности

- Бот и API отвечают **только** `OWNER_TELEGRAM_ID`, всем остальным — молчание / 401.
- Сервер хранит только **публичный** адрес и историю. Сид-фраза и ключи никогда не попадают на сервер и в бот.
  Если в чат прислать что-то похожее на сид-фразу, бот удаляет сообщение и предупреждает.
- Mini App будет подписывать транзакции на телефоне; сервер перед отправкой в сеть проверяет, что подписанные байты —
  это `transfer` именно USDT, именно с вашего адреса и с вашей подписью (`verifySignedTransfer`).
- Каждый запрос Mini App проверяется по подписи `initData` (HMAC с токеном бота).
- Учитываются только переводы настоящего контракта USDT; токены-подделки игнорируются.

## Быстрый старт (тестовая сеть Nile)

1. Создайте бота у [@BotFather](https://t.me/BotFather) → получите токен.
2. Узнайте свой числовой Telegram ID (например, у @userinfobot).
3. Получите бесплатный ключ на [trongrid.io](https://www.trongrid.io/) (можно и без него, но с лимитами).
4. Скопируйте `.env.example` в `.env` и заполните `BOT_TOKEN`, `OWNER_TELEGRAM_ID`, `TRONGRID_API_KEY`.
   Для локального запуска `PUBLIC_URL=http://localhost:3000`, `BOT_MODE=polling`.
5. Нужен Node.js 22.13+:
   ```bash
   npm install
   npm run dev        # или: npm run build && npm start
   ```
6. Напишите боту `/start`, затем `/address T…` с адресом в сети Nile.
   Тестовые TRX и USDT: кран Nile — https://nileex.io/join/getJoinPage

## Сервер (VPS) с HTTPS

```bash
cp .env.example .env   # заполнить, PUBLIC_URL=https://ваш-домен, DOMAIN=ваш-домен, BOT_MODE=webhook, WEBHOOK_SECRET=...
docker compose up -d --build
```
Caddy сам получит сертификат Let's Encrypt. База — `./data/wallet.db` (SQLite), бэкапьте эту папку.

## Переход на основную сеть

`TRON_NETWORK=mainnet` — адрес контракта USDT `TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t` подставится сам.
Сначала пробные переводы на 1–5 USDT.

## Разработка

```bash
npm test          # vitest
npm run typecheck
```

Структура `server/src`:

- `config.ts` — настройки из `.env`, сети nile / mainnet
- `db.ts` — SQLite (встроенный `node:sqlite`): transactions, contacts, settings
- `tron.ts` — клиент TronGrid, кодирование transfer, проверка подписанной транзакции
- `watcher.ts` — опрос сети: новые переводы, статусы исходящих, остаток TRX
- `poisoning.ts` — поиск похожих адресов
- `bot.ts` — бот (grammY)
- `api.ts` — API для Mini App (Fastify) + раздача статики Mini App
- `export.ts` — CSV и xlsx
- `auth.ts` — проверка Telegram initData

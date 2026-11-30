# Games

Игры для компании, которые работают прямо в браузере телефона. Каждая игра — отдельная папка, главная страница со списком — `public/index.html`.

| Папка | Игра |
|---|---|
| [`public/sketchback/`](public/sketchback/) | **Sketchback — нарисуй и вспомни.** Голос диктует слова с номерами, команда зарисовывает, соперники по очереди спрашивают номера |

Сайт статический: без сборки и без сервера. Счёт, раунды и рисунки хранятся в браузере каждого телефона.

## Публикация (Cloudflare Workers)

Сайт лежит в папке `public/`, настройки — в `wrangler.jsonc`.

1. https://dash.cloudflare.com → **Workers & Pages** → **Create** → **Import a repository** → `Games`.
2. **Project name**: `games` (должно совпадать с `name` в `wrangler.jsonc`).
3. **Build command**: пусто. **Deploy command**: `npx wrangler deploy`.
4. **Deploy**.

Адрес: `https://games.<ваш-поддомен>.workers.dev/` — список игр, `…/sketchback/` — игра.
Каждое изменение в `main` выкладывается автоматически.

## Новая игра

Создайте папку `public/имя-игры/` со своим `index.html` и добавьте карточку в `public/index.html`.

## На телефоне

- Открывайте в **Safari** (iPhone) или **Chrome** (Android) — там доступны все голоса синтеза речи.
- iPhone: «Поделиться» → **На экран „Домой“** — игра будет открываться как приложение.
- Беззвучный режим iPhone глушит озвучку.
- Мужской голос: Настройки → Универсальный доступ → Read & Speak → Voices → Russian → Yuri (Enhanced), затем перезапустите браузер.

## Онлайн-режим

`src/worker.js` — сервер комнат на Cloudflare Durable Objects (бесплатный план, SQLite-классы).
Запросы `/api/room/<id>/ws` идут в комнату по WebSocket, всё остальное — статика из `public/`.
Локально: `npx wrangler dev`, затем открыть `http://localhost:8787/sketchback/` в двух окнах.

# Деплой «Тайного Санты» на GitHub + Render.com + Автопинг (15-минутный сон)

В проект уже добавлен workflow автопинга [`.github/workflows/keepalive.yml`](.github/workflows/keepalive.yml), который каждые **10 минут** обращается к `/api/health`, чтобы бесплатный тариф Render не засыпал через 15 минут простоя.

---

## Шаг 1. Загрузите проект на GitHub

Так как на этом ПК не установлен `git`, загрузить файлы проще всего двумя способами:

- **Способ А (через браузер, без установки программ):**
  1. Создайте новый репозиторий на [github.com/new](https://github.com/new) (например, `tenet-maximum-santa`).
  2. Нажмите **uploading an existing file** и перетащите содержимое папки `tenet-maximum-santa` (**кроме** папки `node_modules` и `data`!).
  3. Не забудьте, что папка `.github/workflows/keepalive.yml` тоже должна попасть в репозиторий.

- **Способ Б (через GitHub CLI / Git):**
  Если установите `Git` и `GitHub CLI`:
  ```powershell
  git init
  git add .
  git commit -m "Initial Secret Santa TENET Maximum"
  gh repo create tenet-maximum-santa --private --source=. --push
  ```

---

## Шаг 2. Задеплойте на Render.com (бесплатный тариф)

1. Зайдите на [render.com](https://render.com) (войдите через ваш GitHub).
2. Нажмите **New + → Blueprint** (или **Web Service**) и выберите репозиторий `tenet-maximum-santa`.
3. Render автоматически считает настройки из [`render.yaml`](render.yaml):
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Plan:** `Free`
4. Дождитесь статуса **Live** и скопируйте выданный адрес (например, `https://tenet-maximum-santa.onrender.com`).

---

## Шаг 3. Включите автопинг (чтобы сервер не засыпал каждые 15 минут)

1. Откройте ваш репозиторий на GitHub → **Settings** → **Secrets and variables** → **Actions** → вкладка **Variables**.
2. Нажмите **New repository variable**:
   - **Name:** `APP_URL`
   - **Value:** ваш URL с Render (например `https://tenet-maximum-santa.onrender.com`, без слеша в конце).
3. Перейдите во вкладку **Actions** → **Keep Render Alive (Auto-Ping)** → нажмите **Run workflow** для первой проверки.
   - Примечание: GitHub Actions иногда запускает `cron` с задержкой до 5–15 минут при высокой нагрузке. Для гарантированного пинга ровно каждые 5–10 минут можно дополнительно бесплатно подключить [cron-job.org](https://cron-job.org) или [uptimerobot.com](https://uptimerobot.com) на URL `https://ваш-сайт.onrender.com/api/health`.

---

## Важно про сохранность данных

На бесплатном тарифе Render диск временный (при ручном редеплое или редком системном перезапуске контейнера файл `store.json` очищается). После регистрации коллег и проведения жеребьёвки обязательно нажмите в **🛡️ Организатор → «⬇️ Скачать бэкап JSON»**, чтобы в любой момент за секунду восстановить все пары и чаты.

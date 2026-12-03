# CineLibrary

Personal Cinematic Knowledge Management System.

## Быстрый запуск

Чтобы один раз создать ярлык **CineLibrary** на рабочем столе, выполните из корня проекта:

```powershell
.\scripts\New-CineLibraryShortcut.ps1
```

Та же команда обновляет ярлык, созданный предыдущей версией. Если серверы от старого ярлыка ещё запущены в фоне, сначала завершите текущие операции и выполните `Stop-CineLibrary.ps1`.

Ярлык открывает три окна PowerShell. В окне **Backend** работает API на порту `8000`. **Desktop** запускает интерфейс для компьютера на `http://localhost:5173` и открывает браузер. **Phone** собирает текущую версию и выводит сетевой адрес с портом `4173`. Откройте этот адрес на телефоне в той же домашней сети.

Для остановки сервера закройте его окно PowerShell. Чтобы завершить работу CineLibrary, закройте все три окна после завершения текущих операций.

Для фонового запуска и управления фоновыми серверами выполните из корня проекта в PowerShell:

```powershell
.\scripts\Start-CineLibrary.ps1
.\scripts\Status-CineLibrary.ps1
.\scripts\Restart-CineLibrary.ps1
.\scripts\Stop-CineLibrary.ps1
```

Start и Restart открывают браузер после ответа backend и проверки frontend через прокси Vite. Для запуска без браузера добавьте `-NoBrowser`. Понадобятся существующая `.venv`, Node.js/npm и установленные зависимости frontend.

Журналы и локальное состояние лежат в `logs/local-launch/`. Для каждого сервера хранятся текущий журнал и предыдущий запуск. При ошибке команда печатает причину или путь к журналам. Последние строки нужного журнала можно посмотреть командой `Get-Content -Tail 25 .\logs\local-launch\backend.log` или подставить `frontend.log`. Код `0` означает успех, `1` — ошибку запуска, остановки или состояние, требующее внимания. Статус двух остановленных серверов тоже возвращает `0`.

Если статус показывает `UNMANAGED PORT`, порт занят процессом, запущенным отдельно. Для перехода на ярлык остановите этот экземпляр привычным способом после завершения текущих операций. Перед Stop или Restart завершите импорт, подбор или синхронизацию.

Если Windows блокирует запуск ярлыка, выполните Start в открытом PowerShell, чтобы увидеть причину. Для проверенных файлов из загруженного архива можно снять метку блокировки отдельных скриптов через `Unblock-File -LiteralPath`. Действующую политику PowerShell можно посмотреть через `Get-ExecutionPolicy -List`.

Для доступа с телефона на порту `5173` можно явно добавить `-Lan` при запуске или перезапуске. Статус покажет обнаруженные IPv4-адреса. Backend по-прежнему привязан к loopback. Для локального режима после `-Lan` запустите Restart без этого параметра.

## Ручной запуск

Откройте два окна PowerShell.

В первом окне запустите backend:

```powershell
cd D:\КИНО\CineLibrary
.\.venv\Scripts\Activate.ps1
cd backend
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Во втором окне запустите frontend:

```powershell
cd D:\КИНО\CineLibrary\frontend
npm run dev -- --host localhost --port 5173 --strictPort
```

| Что открыть | Адрес |
|---|---|
| Приложение на компьютере | [localhost:5173](http://localhost:5173/) |
| Приложение на телефоне по домашней сети | [192.168.110.205:4173](http://192.168.110.205:4173/) |
| Замер окна Chrome на телефоне | [192.168.110.205:4173/viewport.html](http://192.168.110.205:4173/viewport.html) |
| Проверка backend | [127.0.0.1:8000/api/health](http://127.0.0.1:8000/api/health) |
| Документация API | [127.0.0.1:8000/docs](http://127.0.0.1:8000/docs) |

Для остановки сервера нажмите `Ctrl+C` в соответствующем окне.

Если при запуске backend появляется `WinError 10013`, проверьте `/api/health`. Ответ `{"status":"healthy"}` означает, что backend уже работает на порту `8000`. Используйте запущенный экземпляр или остановите его перед повторным запуском.

## Доступ с телефона по домашней сети

Запустите backend по инструкции выше. В отдельном окне PowerShell выполните:

```powershell
cd D:\КИНО\CineLibrary\frontend
npm run build
npm run preview -- --host 192.168.110.205 --port 4173 --strictPort
```

Подключите телефон к той же домашней сети и откройте адрес на порту `4173` из таблицы. Если IP компьютера изменился, возьмите новый IPv4 из `ipconfig` и подставьте его в команду и в адрес на телефоне. Предпросмотр передаёт запросы `/api` локальному backend на порт `8000`.

На странице замеров в каждой ориентации сначала снимите замер без клавиатуры, затем нажмите отложенный замер и держите клавиатуру открытой до сохранения результата.

## Project location

D:\КИНО\CineLibrary

## Backend setup

Open the project in PyCharm Professional.

Create a Python virtual environment in the project root:

    python -m venv .venv

Activate it in PowerShell:

    .\.venv\Scripts\Activate.ps1

Install dependencies:

    pip install -r backend\requirements.txt

Run the backend from the backend directory:

    uvicorn app.main:app --reload

Backend:
http://127.0.0.1:8000

API documentation:
http://127.0.0.1:8000/docs

## Movie Database

The backend creates an empty `data\movies.db` automatically on first startup.
Database migrations are stored in:

    backend\app\sql\001_initial_schema.sql
    backend\app\sql\002_add_tmdb_rating.sql

The reproducible five-movie demo dataset is used only by tests and is stored in:

    backend\tests\fixtures\demo_movie_catalog.sql

Local SQLite files are ignored by Git. `data\movies-demo.db` is a recoverable
backup of the former demo catalog; `data\movies.db` is the real catalog.

Available API operations:

    GET /api/movies
    GET /api/movies/{movie_id}
    POST /api/movies/import
    PATCH /api/movies/{movie_id}/user-data
    GET /api/people/{person_id}
    POST /api/people/sync
    POST /api/agents/movie-recommender/recommend
    POST /api/agents/movie-recommender/recommend/jobs
    GET /api/agents/movie-recommender/recommend/jobs/{job_id}
    POST /api/agents/movie-recommender/recommend/jobs/{job_id}/cancel
    POST /api/agents/movie-recommender/sessions/{session_id}/promote
    POST /api/agents/movie-recommender/sessions/{session_id}/promote-many
    POST /api/movies/download-requests/by-tmdb
    GET /api/movies/telegram-settings
    PUT /api/movies/telegram-settings
    POST /api/movies/telegram-settings/test

The list endpoint supports `search`, `watched`, `inWishlist`, `availability`
and `genre` query parameters.

The recommender rebuilds an evidence-based taste profile from watched movies on
every request, combines it with configurator answers and asks Gemini for an exact
number of recommendations. Movie Librarian 1 resolves every recommendation and
builds full TMDB cards in a process-local temporary catalog. Temporary sessions
expire after 24 hours. Promoting a recommendation imports it with
`watched=false`, marks it as downloading, creates a download request and
synchronizes its people records.

Recommendations selected from the temporary catalog are processed together and
sent to the configured Telegram chat in one message. A film selected from a
person's filmography uses the same TMDB import, people synchronization and
Telegram pipeline. Each entry contains the movie's international title and a filesystem-safe name in the form
`CL-000123_International_Title`; the numeric prefix is the permanent movie-card
ID. Configure the bot token and Chat ID from the restored left sidebar. The token
is stored locally in the application database and is never returned by the API.

The frontend uses recommendation jobs so it can show an ordered process log and
request cooperative cancellation. Cancellation takes effect at the next safe
checkpoint; an already running Replicate or TMDB HTTP request is allowed to finish.

## Frontend

Install dependencies and start Vite:

    cd frontend
    npm install
    npm run dev

The frontend loads movies through `/api`, proxied to `http://127.0.0.1:8000` by Vite, and supports title search,
library filters, and editing watched, wishlist and personal rating fields.

## Movie Librarian 1

Movie Librarian 1 accepts a natural-language movie list. Gemini 3 Flash, accessed
through Replicate, identifies the exact film by requesting TMDB search tools.
Python executes those tools, checks the local database and,
for a new TMDB ID, builds a validated draft only from TMDB API responses. The agent
does not write drafts directly to Movie Database.

Set both API credentials in the PowerShell window before starting the backend:

    $env:REPLICATE_API_TOKEN = Read-Host "Replicate API token"
    $env:REPLICATE_MODEL = "google/gemini-3-flash"
    $env:GEMINI_THINKING_LEVEL = "low"
    $env:TMDB_READ_ACCESS_TOKEN = Read-Host "TMDB Read Access Token"
    cd backend
    uvicorn app.main:app --reload

Research endpoint:

    POST /api/agents/movie-librarian-1/research

Example body:

    {
      "movies": ["Arrival (2016)", "Дюна 2021"]
    }

The agent keeps the native TMDB `original_title`, uses the Russian TMDB title for
display and collects text credits only for actors, directors, producers, writers
and composers. Every credit has `personId: null`; People Database records are
outside this agent's responsibilities. TMDB rating is stored separately;
`imdbRating` stays null because TMDB is not a source for IMDb ratings.

## Current limitations

Draft approval/import and a separate IMDb-rating source are not connected yet.

## People catalog

Movie imports start a background TMDB synchronization for their key cast and crew.
Person cards store a profile photo, biography, external IDs, movie credits and the
date of the last successful refresh. Fresh cards are reused; cards older than six
calendar months are replaced from TMDB. Movie-person links are updated on every
sync, even when the person card itself is still fresh.

Run a full catalog synchronization with:

    POST /api/people/sync

Or synchronize one movie after a metadata update:

    POST /api/people/sync?movieId=1

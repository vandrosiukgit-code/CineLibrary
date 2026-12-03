# Opera Torrent History — инструкция по использованию

Вспомогательный инструмент формирования базы данных фильмов CineLibrary.

Скрипт `opera_torrent_history.py` извлекает из журнала загрузок Opera список успешно скачанных `.torrent`-файлов с RuTracker.org за указанный период. Не требует дополнительных Python-пакетов, подключения к интернету, API или ИИ. Не изменяет базы Opera и CineLibrary.

## 1. Расположение файлов

```text
D:\КИНО\CineLibrary\
    .venv\
    catalog_tools\
        opera_torrent_history.py
        README_opera_torrent_history.md
```

## 2. Обязательная подготовка к запуску (Windows PowerShell)

Перейти в корневую папку проекта:

```powershell
cd 'D:\КИНО\CineLibrary'
```

Все команды ниже используют Python непосредственно из виртуального окружения проекта. Активировать окружение отдельно не требуется. Запускать frontend или backend CineLibrary также не нужно.

### Полностью закрыть Opera

На данном компьютере при работающем браузере скрипт получил ошибку `database is locked`. Поэтому перед выгрузкой необходимо закрыть все окна Opera, предварительно сохранив нужные данные.

Проверить, остались ли процессы браузера:

```powershell
Get-Process opera -ErrorAction SilentlyContinue
```

Если команда ничего не выводит, процессы Opera не обнаружены. Если процессы остались, дождись завершения браузера или закрой их штатным способом. Не запускай Opera до окончания выгрузки.

### Проверить путь к базе (при необходимости)

```powershell
Test-Path "$env:APPDATA\Opera Software\Opera Stable\Default\History"
```

Ожидаемый результат — `True`.

## 3. Получить историю за нужный период

Пример: с 27 ноября 2025 года по 27 ноября 2026 года.

```powershell
.\.venv\Scripts\python.exe .\catalog_tools\opera_torrent_history.py --from 2025-11-27 --to 2026-11-27 --history "$env:APPDATA\Opera Software\Opera Stable\Default\History" --output .\catalog_tools\torrents.json
```

Менять нужно только даты после `--from` и `--to`. Формат: `ГГГГ-ММ-ДД`. Обе даты включаются в выборку. Отбор производится по времени начала скачивания, в локальном часовом поясе Windows.

Результат сохраняется в `catalog_tools\torrents.json`. При повторном запуске с тем же именем файл перезаписывается, а не дополняется. Для сохранения предыдущих выгрузок используй разные имена файлов.

### Последние 12 месяцев автоматически

```powershell
$from = (Get-Date).AddYears(-1).ToString('yyyy-MM-dd')
$to = (Get-Date).ToString('yyyy-MM-dd')
.\.venv\Scripts\python.exe .\catalog_tools\opera_torrent_history.py --from $from --to $to --history "$env:APPDATA\Opera Software\Opera Stable\Default\History" --output .\catalog_tools\torrents.json
```

### Вывести результат прямо в терминал

```powershell
.\.venv\Scripts\python.exe .\catalog_tools\opera_torrent_history.py --from 2026-11-01 --to 2026-11-27 --history "$env:APPDATA\Opera Software\Opera Stable\Default\History"
```

### Посмотреть справку

```powershell
.\.venv\Scripts\python.exe .\catalog_tools\opera_torrent_history.py --help
```

## 4. Расположение журнала Opera на данном компьютере

По данным `opera://about` (Opera 140) профиль расположен здесь:

```text
C:\Users\Zver\AppData\Roaming\Opera Software\Opera Stable\Default
```

Файл журнала загрузок:

```text
C:\Users\Zver\AppData\Roaming\Opera Software\Opera Stable\Default\History
```

Текущая версия скрипта автоматически проверяет только `Opera Stable\History` и `Opera GX Stable\History`, без подпапки `Default`. Поэтому **во всех командах выгрузки необходимо передавать `--history` явно**. В командах этой инструкции используется `$env:APPDATA`, который подставляет путь к Roaming текущего пользователя Windows.

Если профиль изменится, открой в Opera `opera://about`, найди строку «Профиль», добавь к пути `\History` и обнови аргумент `--history`. Затем полностью закрой браузер.

База открывается в режиме только чтения; временная копия не создаётся. Работающий браузер может блокировать доступ даже в этом режиме.

## 5. Формат результата

JSON-массив записей, отсортированных по времени скачивания. Условный пример:

```json
[
  {
    "downloaded_at": "2026-05-12T18:32:00+03:00",
    "filename": "[rutracker.org].t6541230.torrent",
    "topic_id": 6541230,
    "topic_url": "https://rutracker.org/forum/viewtopic.php?t=6541230",
    "download_url": "https://rutracker.org/forum/dl.php?t=6541230",
    "local_path": "D:/Downloads/[rutracker.org].t6541230.torrent"
  }
]
```

| Поле | Значение |
|---|---|
| `downloaded_at` | Дата и время начала скачивания с часовым поясом |
| `filename` | Имя торрент-файла |
| `topic_id` | ID раздачи, если удалось определить |
| `topic_url` | Сформированная ссылка на раздачу, если известен ID |
| `download_url` | Последний адрес в цепочке загрузки, если сохранился |
| `local_path` | Путь сохранения файла по журналу Opera |

Неизвестные ID и ссылки могут иметь значение `null`. Повторные скачивания сохраняются отдельными записями.

После запуска без ошибок можно снова открыть Opera. Проверить код завершения сразу после команды Python:

```powershell
$LASTEXITCODE
```

`0` — успешное выполнение, `1` — ошибка импорта. При ошибке ранее созданный JSON может остаться на диске; не принимай его за новую выгрузку.

Открыть результат в Блокноте:

```powershell
notepad .\catalog_tools\torrents.json
```

Посчитать количество записей:

```powershell
@(Get-Content .\catalog_tools\torrents.json -Raw -Encoding UTF8 | ConvertFrom-Json).Count
```

## 6. Вызов из кода CineLibrary

```python
from catalog_tools.opera_torrent_history import get_torrents

torrents = get_torrents(
    date_from="2025-11-27",
    date_to="2026-11-27",
    history_path=r"C:\Users\Zver\AppData\Roaming\Opera Software\Opera Stable\Default\History",
)
```

Функция возвращает список словарей. На данном компьютере передавай третий аргумент `history_path` явно и предварительно закрывай Opera. Импорт сам по себе не запускает выборку и не создаёт JSON-файл. Ошибки чтения и неверных дат передаются вызывающему коду.

## 7. Если возникла проблема

| Симптом | Действие |
|---|---|
| Python или скрипт не найден | Проверить текущую папку и расположение `.venv` и `catalog_tools` |
| Не найден единственный профиль Opera | Указать `--history`, см. раздел 4 |
| `database is locked` | Полностью закрыть Opera, проверить процессы через `Get-Process opera -ErrorAction SilentlyContinue` и повторить запуск |
| `History` не найден | Проверить путь через `Test-Path` и сверить профиль в `opera://about` |
| Неподдерживаемая структура таблицы | Передать сообщение об ошибке Codex для адаптации скрипта к версии браузера |
| Начальная дата позже конечной | Проверить параметры периода |
| Результат `[]` | Проверить период, профиль и журнал загрузок Opera (`Ctrl+J`) |
| Не удаётся записать JSON | Проверить права и наличие папки назначения |

## 8. Ограничения и назначение в проекте

- Читается только сохранившийся журнал загрузок, а не история посещений страниц.
- Выбираются завершённые загрузки `.torrent`, связанные с доменом `rutracker.org` или его поддоменами. Другие домены и зеркала не учитываются.
- Удалённые из журнала записи не восстанавливаются. Физическое наличие `.torrent` на диске не требуется.
- Скачивание торрент-файла не подтверждает загрузку содержимого раздачи или просмотр фильма.
- Скрипт не определяет название фильма через TMDB, не посещает страницы раздач и не добавляет фильмы в каталог. Эти операции выполняются отдельно.
- JSON может содержать личные пути и историю загрузок. Храни его локально, не добавляй в Git без необходимости.

Инструкция обновлена по исходному коду и результатам фактических попыток запуска 27.11.2026. Путь к базе подтверждён переходом от ошибки поиска профиля к ошибке блокировки SQLite. Успешная выгрузка после закрытия Opera пока не подтверждена. Скрипт не изменён.

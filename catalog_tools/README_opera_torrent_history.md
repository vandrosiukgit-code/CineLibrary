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

## 2. Подготовка к запуску (Windows PowerShell)

Перейти в корневую папку проекта:

```powershell
cd 'D:\КИНО\CineLibrary'
```

Все команды ниже используют Python непосредственно из виртуального окружения проекта. Активировать окружение отдельно не требуется. Запускать frontend или backend CineLibrary также не нужно.

## 3. Получить историю за нужный период

Пример: с 27 ноября 2025 года по 27 ноября 2026 года.

```powershell
.\.venv\Scripts\python.exe .\catalog_tools\opera_torrent_history.py --from 2025-11-27 --to 2026-11-27 --output .\catalog_tools\torrents.json
```

Менять нужно только даты после `--from` и `--to`. Формат: `ГГГГ-ММ-ДД`. Обе даты включаются в выборку. Отбор производится по времени начала скачивания, в локальном часовом поясе Windows.

Результат сохраняется в `catalog_tools\torrents.json`. При повторном запуске с тем же именем файл перезаписывается, а не дополняется. Для сохранения предыдущих выгрузок используй разные имена файлов.

### Последние 12 месяцев автоматически

```powershell
$from = (Get-Date).AddYears(-1).ToString('yyyy-MM-dd')
$to = (Get-Date).ToString('yyyy-MM-dd')
.\.venv\Scripts\python.exe .\catalog_tools\opera_torrent_history.py --from $from --to $to --output .\catalog_tools\torrents.json
```

### Вывести результат прямо в терминал

```powershell
.\.venv\Scripts\python.exe .\catalog_tools\opera_torrent_history.py --from 2026-11-01 --to 2026-11-27
```

### Посмотреть справку

```powershell
.\.venv\Scripts\python.exe .\catalog_tools\opera_torrent_history.py --help
```

## 4. Где скрипт ищет журнал Opera

По умолчанию проверяются:

- `%APPDATA%\Opera Software\Opera Stable\History`
- `%APPDATA%\Opera Software\Opera GX Stable\History`

Если не найден ни один файл или найдены оба, необходимо указать путь вручную. Открой в Opera `opera://about`, найди путь к профилю и передай его параметром `--history`.

Пример для стандартной Opera:

```powershell
.\.venv\Scripts\python.exe .\catalog_tools\opera_torrent_history.py --from 2025-11-27 --to 2026-11-27 --history "$env:APPDATA\Opera Software\Opera Stable\History" --output .\catalog_tools\torrents.json
```

Можно указать как сам файл `History`, так и папку профиля. База открывается в режиме только чтения; временная копия не создаётся. Если браузер блокирует доступ, полностью закрой Opera и повтори команду.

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
)
```

Функция возвращает список словарей. При необходимости передай третий аргумент `history_path` с путём к базе или профилю. Импорт сам по себе не запускает выборку и не создаёт JSON-файл. Ошибки чтения и неверных дат передаются вызывающему коду.

## 7. Если возникла проблема

| Симптом | Действие |
|---|---|
| Python или скрипт не найден | Проверить текущую папку и расположение `.venv` и `catalog_tools` |
| Не найден единственный профиль Opera | Указать `--history`, см. раздел 4 |
| База занята / ошибка SQLite | Полностью закрыть Opera и повторить запуск |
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

Инструкция составлена по исходному коду `opera_torrent_history.py`. Работа с реальной базой Opera пользователя требует локальной проверки.

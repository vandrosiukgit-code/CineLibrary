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
.\.venv\Scripts\python.exe .\catalog_tools\opera_torrent_history.py --from 2025-11-27 --to 2026-11-27 --history "$env:APPDATA\Opera Software\Opera Stable\Default\History" --output .\catalog_tools\torrents.txt
```

Менять нужно только даты после `--from` и `--to`. Формат: `ГГГГ-ММ-ДД`. Обе даты включаются в выборку. Отбор производится по времени начала скачивания, в локальном часовом поясе Windows.

Результат сохраняется в `catalog_tools\torrents.txt`. При повторном запуске с тем же именем файл перезаписывается, а не дополняется. Для сохранения предыдущих выгрузок используй разные имена файлов.

### Последние 12 месяцев автоматически

```powershell
$from = (Get-Date).AddYears(-1).ToString('yyyy-MM-dd')
$to = (Get-Date).ToString('yyyy-MM-dd')
.\.venv\Scripts\python.exe .\catalog_tools\opera_torrent_history.py --from $from --to $to --history "$env:APPDATA\Opera Software\Opera Stable\Default\History" --output .\catalog_tools\torrents.txt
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

Обычный текст UTF-8: одно исходное имя скачанного файла на строку, без конечного расширения `.torrent`. Даты, ссылки и другие метаданные в TXT не включаются. Порядок хронологический; повторные загрузки сохраняются. Если совпадений нет, файл будет пустым. Имена не преобразуются в названия фильмов: если Opera сохранила имя с ID раздачи, оно останется таким же.

## 6. Использование из Python

Функция `get_torrents` сохраняет прежний интерфейс и возвращает список словарей для интеграции с CineLibrary. Чтобы получить только имена:

```python
from catalog_tools.opera_torrent_history import get_torrents

rows = get_torrents('2025-11-27', '2026-11-27',
    history_path=r'C:\Users\Zver\AppData\Roaming\Opera Software\Opera Stable\Default\History')
names = [row['filename'][:-len('.torrent')] for row in rows]
```

## 7. Диагностика

- `database is locked`: полностью закрой Opera и повтори запуск.
- `Не найден единственный профиль Opera`: передай `--history` как в основной команде.
- Пустой TXT: проверь период и журнал Opera (`Ctrl+J`). Скрипт извлекает только сохранённые записи завершённых загрузок RuTracker, не историю посещений и не данные торрент-клиента.
- После запуска проверь `$LASTEXITCODE`: 0 — успех, 1 — ошибка импорта. При ошибке старый файл выгрузки может сохраниться.

Количество строк выгрузки:

```powershell
(Get-Content .\catalog_tools\torrents.txt -Encoding UTF8 | Measure-Object -Line).Lines
```

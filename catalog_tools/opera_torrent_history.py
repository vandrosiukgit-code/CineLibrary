"""Вспомогательный инструмент формирования базы данных фильмов CineLibrary.

Извлекает из журнала загрузок Opera завершённые загрузки .torrent
с RuTracker.org за заданный период. Не изменяет базы браузера и CineLibrary,
не обращается к сети и не требует сторонних Python-пакетов.
"""

import argparse
import os
import re
import sqlite3
import sys
from contextlib import closing
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path, PureWindowsPath
from urllib.parse import parse_qs, urlsplit

CHROMIUM_EPOCH = datetime(1601, 1, 1, tzinfo=timezone.utc)


def _timestamp(value):
    return (value.astimezone(timezone.utc) - CHROMIUM_EPOCH) // timedelta(microseconds=1)


def _is_rutracker(url):
    try:
        host = (urlsplit(url).hostname or '').lower().rstrip('.')
        return host == 'rutracker.org' or host.endswith('.rutracker.org')
    except ValueError:
        return False


def _topic_id(urls, filename):
    for url in urls:
        if not _is_rutracker(url):
            continue
        parsed = urlsplit(url)
        if parsed.path.rsplit('/', 1)[-1].lower() in ('dl.php', 'viewtopic.php'):
            value = parse_qs(parsed.query).get('t', [''])[0]
            if re.fullmatch(r'[0-9]+', value):
                return int(value)
    match = re.search(r'(?:^|[. _\-\]])t[=_]?(\d+)(?=\.torrent$|[. _\-])', filename, re.I)
    return int(match.group(1)) if match else None


def _history_path(history_path):
    if history_path is not None:
        path = Path(history_path).expanduser()
        if path.is_dir():
            path = path / 'History'
    else:
        appdata = os.environ.get('APPDATA')
        if not appdata:
            raise FileNotFoundError('APPDATA не задан. Укажите --history.')
        base = Path(appdata) / 'Opera Software'
        candidates = [base / name / 'History' for name in ('Opera Stable', 'Opera GX Stable')]
        found = [p for p in candidates if p.is_file()]
        if len(found) != 1:
            raise FileNotFoundError('Не найден единственный профиль Opera. Укажите --history (путь из opera://about).')
        path = found[0]
    if not path.is_file():
        raise FileNotFoundError(f'Файл History не найден: {path}')
    return path.resolve()


def get_torrents(date_from: str, date_to: str, history_path=None) -> list[dict]:
    """Вернуть список загрузок; обе даты YYYY-MM-DD включительно.

    Период и возвращаемое время соответствуют локальному часовому поясу ОС.
    Повторные скачивания сохраняются как отдельные события.
    history_path: файл History или папка профиля Opera; None — автопоиск.
    """
    start = date.fromisoformat(date_from)
    end = date.fromisoformat(date_to)
    if start > end:
        raise ValueError('Начальная дата позже конечной.')
    lower = _timestamp(datetime.combine(start, time.min))
    upper = _timestamp(datetime.combine(end + timedelta(days=1), time.min))
    path = _history_path(history_path)
    result = []
    # SQLite открывается только для чтения. Единая транзакция обеспечивает
    # согласованное чтение таблиц, включая доступные записи WAL.
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=5)) as db:
        try:
            db.row_factory = sqlite3.Row
            db.execute('BEGIN')
            columns = {r['name'] for r in db.execute('PRAGMA table_info(downloads)')}
            required = {'id', 'target_path', 'start_time', 'state'}
            if not required <= columns:
                raise sqlite3.DatabaseError('Неподдерживаемая структура таблицы downloads.')
            optional = ('current_path', 'tab_url', 'tab_referrer_url', 'referrer', 'site_url')
            fields = ', '.join(name for name in optional if name in columns)
            sql = 'SELECT id, target_path, start_time' + (', ' + fields if fields else '')
            sql += ' FROM downloads WHERE state = 1 AND start_time >= ? AND start_time < ? ORDER BY start_time, id'
            chain_columns = {r['name'] for r in db.execute('PRAGMA table_info(downloads_url_chains)')}
            if not {'id', 'chain_index', 'url'} <= chain_columns:
                raise sqlite3.DatabaseError('Неподдерживаемая структура downloads_url_chains.')
            for row in db.execute(sql, (lower, upper)):
                local_path = row['target_path'] or (row['current_path'] if 'current_path' in columns else '') or ''
                filename = PureWindowsPath(local_path).name
                if not filename.lower().endswith('.torrent'):
                    continue
                chain = [r['url'] for r in db.execute('SELECT url FROM downloads_url_chains WHERE id = ? ORDER BY chain_index', (row['id'],)) if r['url']]
                urls = chain + [row[name] for name in optional[1:] if name in columns and row[name]]
                source_urls = [url for url in urls if _is_rutracker(url)]
                if not source_urls:
                    continue
                topic = _topic_id(source_urls, filename)
                downloaded = (CHROMIUM_EPOCH + timedelta(microseconds=row['start_time'])).astimezone()
                result.append({'downloaded_at': downloaded.isoformat(), 'filename': filename,
                               'topic_id': topic, 'topic_url': f'https://rutracker.org/forum/viewtopic.php?t={topic}' if topic is not None else None,
                               'download_url': chain[-1] if chain else None, 'local_path': local_path})
        finally:
            db.close()
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--from', dest='date_from', required=True, help='YYYY-MM-DD')
    parser.add_argument('--to', dest='date_to', required=True, help='YYYY-MM-DD, включительно')
    parser.add_argument('--history', help='Путь к History или папке профиля Opera')
    parser.add_argument('--output', type=Path, help='Необязательный путь к текстовому файлу UTF-8')
    args = parser.parse_args()
    try:
        data = get_torrents(args.date_from, args.date_to, args.history)
        output = '\n'.join(item['filename'][:-len('.torrent')] for item in data)
        if output:
            output += '\n'
        if args.output:
            args.output.write_text(output, encoding='utf-8')
        else:
            print(output, end='')
    except (OSError, ValueError, OverflowError, sqlite3.Error) as exc:
        print(f'Ошибка импорта: {exc}. Если база занята, закройте Opera и повторите попытку.', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())

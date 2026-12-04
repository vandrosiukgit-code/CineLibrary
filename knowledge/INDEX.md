# Память CineLibrary

- [Устройство и состояние](STATE.md) — путь от действия в интерфейсе до данных, границы подсистем и существующие проверки.
- [Решения и открытые вопросы](DECISIONS.md) — смысл просмотра, заявки и Movie DNA, расхождения между кодом и заданиями.
- [Дорожная карта для Motorola Edge 70 Fusion](ROADMAP.md) — действующий план мобильной версии и условия приёмки.
- [Архив общей дорожной карты](ROADMAP-ARCHIVE-2026-11-26.md) — прежние этапы и их статус на момент смены приоритета.

Срез от 25 ноября 2026 года описывает рабочее дерево на тот момент. Условия проверок приведены в [заметке о состоянии](STATE.md). [Правила проекта](../AGENTS.md) · [Правила памяти](../docs/PROJECT_MEMORY_CONCEPT.md) · [Правила тестирования](../docs/TESTING.md)

## Быстрые маршруты

- Подпись карточки — `movie-info` в [App.tsx](../frontend/src/App.tsx), стили в [App.css](../frontend/src/App.css). Проверка — карточка на рабочей ширине.
- Фильтр личной библиотеки — `matchesCatalog` в [catalogFilters.ts](../frontend/src/data/catalogFilters.ts); принадлежность задают [movieApi.ts](../frontend/src/data/movieApi.ts) и [movies.py](../backend/app/repositories/movies.py). Проверка — подходящий и исключённый фильмы, а для принадлежности — общий фильм вне коллекции.
- Ручной запуск, остановка и сводка — [MediaSyncDialog.tsx](../frontend/src/components/MediaSyncDialog.tsx). Сканирование и сверка — [media_scan.py](../backend/app/services/media_scan.py), [media_sync.py](../backend/app/services/media_sync.py). Общий статус читает `MOVIE_AVAILABILITY_SQL`. Проверка на временных файлах — [test_media_scan.py](../backend/tests/test_media_scan.py).
- Формат Telegram — `_format_movie` и `send_movie_requests` в [telegram_delivery.py](../backend/app/services/telegram_delivery.py). Проверка с имитацией транспорта — [test_movie_download.py](../backend/tests/test_movie_download.py).

Для продолжения задачи используйте её локальную карту в `temp_docs/`. Контрольные маршруты и условия сравнения описаны в [OPT-00](OPT-00_DIAGNOSTIC.md).

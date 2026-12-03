# CineLibrary — единое окно настройки и синхронизации библиотеки

## 0. Исходный интерфейс и приоритет задания

![Исходное окно настройки медиатеки][before-image]

Скриншот показывает состояние **до исправления**. Он нужен для идентификации существующего окна «Настройки медиатеки» и диагностики недостатков, а не для воспроизведения целевого дизайна. Найди также кнопку синхронизации на главном экране по её текущему назначению.

Изображение встроено в Markdown в формате PNG/Base64. Если оно не отображается, извлеки строку после `data:image/png;base64,` из определения `[before-image]` в конце файла, декодируй её стандартной библиотекой Python `base64.b64decode` во временный PNG и открой доступным инструментом просмотра. Не добавляй этот скриншот в ресурсы приложения.

Настоящее задание заменяет два отдельных задания `CineLibrary_Media_Library_Settings_Prompt.md` и `CineLibrary_Library_Synchronization_Prompt.md`. При противоречиях использовать данный документ. Если одно из прежних заданий уже реализовано, переиспользовать результат; не создавать второй набор компонентов или настроек.

## 1. Цель задачи

Переработать пользовательский интерфейс и управление сеансами синхронизации библиотеки. Сейчас нажатие кнопки запускает синхронизацию непосредственно. Необходимо заменить это поведение открытием окна параметров, из которого пользователь самостоятельно запускает процесс.

Объединить первоначальную конфигурацию медиатеки (корневая папка и исключения) с параметрами и управлением синхронизацией в едином окне, открываемом с главного экрана. Удалить пункт «Медиатека» / «Настройки медиатеки» из боковой панели и прежний самостоятельный путь открытия окна. Не удалять функциональность настройки папки и исключений, её API или сохранённые данные. Не затрагивать другие пункты боковой панели.

Сохранить существующий механизм обнаружения медиафайлов и сопоставления с каталогом. Использовать его как основу, расширяя только в объёме, необходимом для реализации согласованных требований.

## 2. Подготовительный этап

- Изучить AGENTS.md, TESTING.md и актуальную документацию проекта в docs согласно правилам проекта.
- Найти существующее окно настройки медиатеки, пункт боковой панели, обработчики выбора и отключения папки, исключений, их валидации и сохранения. Проверить семантику выбора серверных каталогов с ПК и смартфона.
- Найти существующую кнопку синхронизации, монитор медиатеки, API, планировщик, правила именования файлов и сервис «Добавить в библиотеку».
- Определить фактическую модель хранения конфигурации, доступности файлов, прогресса и результатов.
- Проверить наличие уже реализованных механизмов фоновых задач, журналирования и отмены.
- Составить краткий план изменений и выполнять задачу поэтапно. Не дублировать существующие подсистемы.

## 3. Назначение кнопки главного экрана

Название кнопки — **«Синхронизация библиотеки»**.

Нажатие открывает единое модальное окно конфигурации и параметров. Это единственная штатная точка входа в настройку медиатеки и синхронизацию. Само открытие окна не инициирует сканирование, не изменяет каталог и не вызывает внешние API.

Если сеанс уже выполняется, открытие окна показывает его фактический прогресс и журнал, а не запускает второй сеанс.

## 4. Композиция окна параметров

Использовать единый стандарт модальных окон CineLibrary. В одном окне разместить две смысловые группы: «Расположение медиатеки» и «Параметры синхронизации». Это не два самостоятельных модальных окна. Предпочтительно использовать последовательные секции в общей прокручиваемой области; не вводить дополнительную навигацию без необходимости.

Порядок элементов:

1. Заголовок и краткое пояснение.
2. Корневая папка медиатеки и исключения.
3. Основные видеоформаты.
4. DVD и Blu-ray.
5. Незавершённые загрузки.
6. Автоматическая синхронизация.
7. Общие кнопки управления.

### 4.1. Корневая папка и исключения

- Корневая папка: отображать сохранённый путь и компактное действие «Изменить». Если папка не задана, показывать понятное пустое состояние и действие «Выбрать папку».
- «Отключить папку»: отдельное вторичное действие, сохранить существующую семантику отключения. Не удалять файлы или каталог фильмов. Если действие требует подтверждения по существующей логике, сохранить его.
- Исключения: один путь на строку с иконкой папки и кнопкой удаления справа. При отсутствии исключений — нейтральная подпись «Нет исключений» и возможность добавить папку, когда это допустимо.
- «Добавить исключение» разместить непосредственно под списком, а не между корневым путём и списком.
- При удалении исключения удалить только запись конфигурации. Не выполнять физическое удаление файлов.
- Использовать существующие проверки путей и корректно показывать их результаты. Проверять принадлежность исключения корневой папке и дубликаты в рамках действующего контракта; если правила не определены, не менять их молча.
- При длинных путях обеспечить перенос или контролируемое сокращение с возможностью увидеть полный путь, в том числе на сенсорном экране.
- При ошибке применения не показывать ложное подтверждение успеха. Не терять введённые данные.
- Состояния hover, focus-visible, disabled и выполнения операции должны быть различимы, без скачков геометрии. Не допускать повторного отправления операции, пока она выполняется.

Пояснение группы: «Укажите расположение вашей коллекции фильмов». Пояснение исключений: «Папки, которые не нужно сканировать». Путь отображается с иконкой папки; действие изменения компактное, отключение визуально вторичное. Исключения — единый список, без полноширинных кнопок удаления. Использовать существующий механизм выбора папок и серверную валидацию. Не подменять серверный путь путём смартфона. Не прописывать демонстрационные пути в коде.

Если корневая папка не задана, пользователь может настроить её здесь же. Ручная синхронизация недоступна до сохранения корректного корневого пути; показать понятную причину. Не добавлять кнопку «Продвинутые настройки», отдельные диагностические панели или несогласованные функции.

### 4.2. Перенос из боковой панели

Переиспользовать существующие обработчики и компоненты конфигурации. Удалить старую точку входа и ставшие неиспользуемыми оболочки модального окна, не удаляя общие компоненты и действующие сервисы. Устранить дублирование настроек. Обновить документацию о расположении функции. Сохранить конфигурацию всех существующих пользователей в пределах действующей модели проекта.

## 5. Основные видеоформаты

Предоставить набор независимых флажков. Отображать понятное название и расширение, если оно отличается от названия.

| Формат | Расширения | Предлагаемое начальное значение |
|---|---|---|
| MKV | .mkv | Включён |
| MP4 | .mp4 | Включён |
| AVI | .avi | Включён |
| MOV | .mov | Включён |
| MPEG / MPG | .mpeg, .mpg | Включён |
| WMV | .wmv | Включён |
| M4V | .m4v | Включён |
| WebM | .webm | Включён |

Разместить флажки компактной сеткой в две колонки на ПК, при необходимости в одну колонку на телефоне. Добавить действия «Выбрать все» и «Снять все» для общего списка форматов. Показывать число выбранных форматов.

Не включать дополнительные редкие видеоформаты. При первом запуске новой конфигурации использовать указанные начальные значения, сохраняя уже существующие явно заданные пользовательские параметры там, где они совместимы.

## 6. DVD и Blu-ray

| Формат | Расширение или структура | Предлагаемое начальное значение |
|---|---|---|
| DVD-Video | VIDEO_TS | Включён |
| Blu-ray | BDMV | Включён |
| Образы дисков | .iso | Включён |
| Transport Stream | .ts | Включён |
| Blu-ray Video | .m2ts, .mts | Включён |
| DVD Video Object | .vob | Выключен |

Распознавать DVD и Blu-ray как единое медиапроизведение, а не как набор независимых фильмов. Внутренние файлы распознанной дисковой структуры не должны повторно учитываться отдельно. Сохранить действующие правила обработки структур дисков и образов; не считать произвольный ISO доказанным видеообразом только по расширению.

Перечень форматов, их расширений и правил обнаружения должен иметь единый источник на стороне Backend. Frontend получает поддерживаемые параметры из существующего или расширенного контракта настроек. Сопоставление расширений — без учёта регистра.

## 7. Незавершённые загрузки

Добавить флажок **«Учитывать файлы .!qb»** (по умолчанию включён).

Пояснение: «Распознавать незавершённые загрузки при определении доступности фильмов».

Использовать существующий механизм распознавания таких файлов по файловой системе. Применять фильтр выбранных видеоформатов к исходному расширению медиафайла до суффикса незавершённой загрузки.

Не добавлять интеграцию с торрент-клиентом, его API, журналами или сетевыми настройками. Наличие незавершённого файла не подтверждает активность скачивания в данный момент.

## 8. Автоматическая синхронизация

Добавить выпадающий список «Период синхронизации»:

- Отключена — только вручную.
- Каждые 30 секунд.
- Каждую минуту.
- Каждые 5 минут (предлагаемое начальное значение).
- Каждые 10 минут.
- Каждые 15 минут.
- Каждые 30 минут.
- Каждый час.
- Каждые 2 часа.

Дополнительные флажки:

- «Синхронизировать при запуске CineLibrary» — по умолчанию включён.
- «Уведомлять об изменениях» — по умолчанию выключен. Показывать краткое уведомление в интерфейсе при появлении или исчезновении медиафайлов; не создавать новую внешнюю систему уведомлений.

Стартовая синхронизация относится к запуску приложения на стороне Backend, а не к открытию каждой вкладки браузера. При выборе «только вручную» исключить также автоматический стартовый запуск; в интерфейсе сделать эту зависимость понятной.

Изменение сохранённого периода должно применяться без перезапуска приложения. Не запускать немедленную синхронизацию только по факту сохранения настроек. Автоматические сеансы не открывают модальное окно сами по себе.

## 9. Управление параметрами и запуском

| Кнопка | Поведение |
|---|---|
| Применить | Сохраняет корневую папку, исключения и параметры синхронизации как общую постоянную конфигурацию для следующих ручных и автоматических сеансов. Не закрывает окно и не запускает сканирование. |
| Синхронизировать | Запускает сеанс с текущим набором параметров сканирования, включая неприменённые изменения форматов, на сохранённой области медиатеки. Не сохраняет их как новые значения по умолчанию. |
| Отмена | Закрывает окно и отбрасывает неприменённые изменения. Уже применённые настройки сохраняются. |

При повторном открытии загружать сохранённую конфигурацию. Показывать наличие несохранённых изменений. Блокировать применение и запуск при отсутствии выбранных форматов с понятным пояснением. При ошибке сохранения не сообщать об успехе.

Корневая папка и исключения редактируются в черновике до нажатия «Применить». Если прежнее окно сохраняло их немедленно, адаптировать UI к единому механизму применения, переиспользуя существующие операции Backend. Не показывать частично сохранённую конфигурацию как полностью применённую; валидировать весь набор до записи, использовать атомарное сохранение там, где это возможно. При ошибке сохранить черновик и сообщить о фактически применённых изменениях, если откат невозможен.

**Правило области сканирования:** если изменены корневая папка или исключения, перед ручным запуском необходимо нажать «Применить». До этого кнопка запуска недоступна с пояснением. Разовые параметры сеанса (форматы и учёт незавершённых файлов) можно использовать без сохранения. Такое разделение исключает случайное изменение глобальных статусов доступности при сканировании временно выбранного каталога. Смена области не должна запускать сканирование сама по себе; очередной автоматический сеанс использует новую сохранённую конфигурацию. При отключении папки остановить планирование новых сеансов; не считать файлы физически удалёнными. Сохранить штатную семантику отображения отключённой области, не выдавая устаревшие сведения за актуальные.

Различать параметры постоянной конфигурации и снимок параметров конкретного сеанса. Ручной запуск не изменяет расписание автоматически: неприменённые параметры периодичности, стартового запуска и уведомлений не меняют настройки автоматического планировщика. Изменение настроек во время работы не должно влиять на уже запущенный сеанс.

## 10. Выполнение синхронизации

После явного запуска переключать окно в режим выполнения. Показывать:

- Текущий фактический этап работы.
- Количество обнаруженных и обработанных медиафайлов.
- Индикатор прогресса и процент, только если известен достоверный объём работы.
- Время выполнения.
- Текущие результаты и ошибки по мере их появления.
- Журнал операций в реальном времени.

Если общий объём ещё неизвестен, показывать неопределённый индикатор выполнения и название этапа. Не имитировать проценты таймером.

Пример этапов (уточнить по фактическому алгоритму): проверка папки, обход файловой системы, сопоставление с каталогом, обновление состояний, формирование отчёта.

## 11. Журнал и управление процессом

Журнал должен отображать время, уровень и содержание реальных событий в хронологическом порядке. Различать обычные сообщения, предупреждения и ошибки. Предусмотреть прокрутку, автоматическое следование за новыми сообщениями, если пользователь находится в конце журнала, и копирование журнала для диагностики.

Предусмотреть кнопки:

- «Свернуть» — позволяет продолжить работу с каталогом; сеанс продолжает выполняться в фоне.
- «Остановить» — запрашивает безопасную отмену в ближайшей допустимой точке алгоритма. Не обозначать отменённый процесс как успешно завершённый.

Повторное открытие окна восстанавливает отображение текущего сеанса. Использовать существующий механизм фоновых заданий, если он подходит. Не создавать фиктивные события или показатели.

## 12. Итоговый отчёт

После завершения ручного сеанса показывать фактический итог. Различать успешное завершение, завершение с предупреждениями, ошибку и отмену.

В отчёте предусмотреть:

- Количество обнаруженных медиафайлов.
- Количество успешно синхронизированных медиафайлов.
- Количество медиафайлов с неправильным форматом имени.
- Количество ошибок и доступ к журналу.
- Продолжительность сеанса.

Счётчики должны иметь согласованную семантику и не учитывать один объект несколько раз. Для автоматического сеанса результаты должны быть доступны при последующем открытии окна; достаточно последнего отчёта, отдельная история всех сеансов не требуется.

## 13. Медиафайлы с неправильным форматом имени

Если обнаружены медиафайлы, имена которых не соответствуют существующему стандарту именования CineLibrary, вывести их в отдельном разделе итогового отчёта.

Заголовок: **«Медиафайлы с неправильным форматом имени»**.

Пояснение: «Эти медиафайлы не удалось синхронизировать из-за несоответствия стандарту именования CineLibrary».

Показывать исходные имена файлов или соответствующих каталогов дисковых структур без интеллектуальной обработки. Поддержать перенос длинных имён и прокрутку большого списка. Не смешивать нарушения формата имени с сетевыми ошибками, ошибками чтения диска или корректно типизированными именами, для которых отсутствует запись каталога.

Под списком разместить единственную кнопку **«Добавить в библиотеку»**. Не добавлять флажки выбора отдельных файлов, накопительный список, отдельный менеджер или новый сервис распознавания. Если список пуст, не отображать раздел и кнопку.

## 14. Передача данных существующему сервису

Нажатие «Добавить в библиотеку» должно передавать весь список исходных имён из соответствующего раздела отчёта существующему сервису «Добавить в библиотеку», предназначенному для обработки неструктурированных данных, и непосредственно запускать его штатный рабочий процесс.

Не требовать ручного копирования текста или повторного нажатия кнопки запуска. Использовать существующий контракт сервиса и предусмотренный им интерфейс обработки результатов. Не обходить действующие этапы проверки и подтверждения добавления карточек, если они предусмотрены.

Не создавать второй агент, новый алгоритм смысловой очистки имён или отдельный механизм получения метаданных. Не инициировать платные запросы автоматически при сканировании. Предотвратить повторный запуск импорта из-за двойного нажатия; при ошибке передачи сохранить доступность исходного отчёта и показать ошибку.

Не отправлять абсолютные локальные пути внешним моделям, если для обработки достаточно имён. Не считать обнаружение файла фактом просмотра; для новых записей использовать существующие правила проекта, включая состояние «Хочу посмотреть» по умолчанию, если пользователь явно не указал обратное.

## 15. Архитектура и безопасность синхронизации

- Ручной, стартовый и периодический запуск используют один механизм синхронизации.
- Предотвратить одновременное выполнение нескольких сеансов и накопление очереди повторных автоматических запусков.
- При недоступности корневой папки, отключении диска или неполном обходе не считать непроверенные файлы удалёнными. Сохранять последние достоверные сведения.
- При смене корневой папки или исключений не считать объекты вне новой области физически удалёнными только по факту смены конфигурации. При исключении формата из конфигурации не переводить ранее обнаруженные файлы этого формата автоматически в состояние «Нет на диске» только на основании изменения настроек.
- Не изменять, не переименовывать и не удалять физические файлы. Не удалять карточки каталога, пользовательские оценки и состояние просмотра при исчезновении медиафайла.
- После подтверждённого изменения доступности обновлять карточки каталога без полной перезагрузки страницы, используя существующий механизм обновления данных.
- Сохранить механизм сопоставления файлов по принятому стандарту CineLibrary и существующие сведения о последнем обнаружении.
- Сканирование и формирование отчёта выполняются локально, без ИИ и внешних API.
- Настройки и состояние задач должны соответствовать действующей модели пользователя проекта. Не раскрывать локальные пути и диагностические данные неавторизованным пользователям.
- Не создавать отдельный микросервис или избыточную инфраструктуру. Изменения схемы данных допустимы только при доказанной необходимости; использовать безопасные миграции с сохранением существующих данных.

## 16. Дизайн, адаптивность и композиционный эскиз

Сохранить тёмную палитру, золотистый акцент и существующие шрифты CineLibrary. Использовать общие компоненты модальных окон, дизайн-токены и набор иконок проекта.

Для блока папки и исключений использовать FolderOpen, Folder, Plus, Trash2 или X из существующего набора иконок. У кнопки удаления исключения должно быть доступное имя «Убрать исключение», а не «Удалить файл». Для длинных путей предусмотреть перенос или контролируемое сокращение с возможностью увидеть полный путь на ПК и телефоне. При множестве исключений ограничить высоту списка либо обеспечить прокрутку содержимого. Вторичные действия не должны конкурировать с кнопкой запуска. Использовать состояния hover, focus-visible, disabled без скачков геометрии. Не добавлять новых библиотек только ради иконок.

Ориентиры: внутренние отступы 24 px, заголовок 24 px, заголовки групп 16 px, основной текст 14–16 px, вторичный текст 13–14 px, поля и кнопки высотой 42–44 px. Ширину окна выбрать по содержимому (ориентировочно 560–640 px для двух колонок). Не уменьшать шрифты ради размещения всех элементов. На смартфоне предусмотреть прокрутку и удобные области нажатия. Управляющие кнопки должны оставаться доступными.

Условная схема окна параметров:

```text
Синхронизация библиотеки                         ×
Настройте параметры обнаружения медиафайлов
Расположение медиатеки
 Папка медиатеки
 [папка] D:\КИНО                     [Изменить]
                                Отключить папку
 Исключения
 Папки, которые не нужно сканировать
 [папка] D:\КИНО\CineLibrary          [убрать]
 + Добавить исключение
─────────────────────────────────────────────────
Форматы видеоданных                 Выбрать все
Основные видеоформаты               Снять все
 ☑ MKV          ☑ MP4
 ☑ AVI          ☑ MOV
 ☑ MPEG / MPG   ☑ WMV
 ☑ M4V          ☑ WebM
DVD и Blu-ray
 ☑ VIDEO_TS     ☑ BDMV
 ☑ ISO          ☑ TS
 ☑ M2TS / MTS   ☐ VOB
─────────────────────────────────────────────────
 ☑ Учитывать файлы .!qb
Автоматическая синхронизация
 Период: [ Каждые 5 минут                 ▾ ]
 ☑ Синхронизировать при запуске CineLibrary
 ☐ Уведомлять об изменениях
─────────────────────────────────────────────────
 [Отмена]    [Применить]    [Синхронизировать]
```

Условная схема итогового отчёта:

```text
Синхронизация завершена
Обнаружено: …   Синхронизировано: …   Ошибки: …
Медиафайлы с неправильным форматом имени
 ┌─────────────────────────────────────────────┐
 │ Исходное имя файла 1                        │
 │ Исходное имя файла 2                        │
 └─────────────────────────────────────────────┘
              [Добавить в библиотеку]
Журнал синхронизации                         ▾
                                      [Закрыть]
```

Схемы являются композиционными ориентирами, а не готовой разметкой. Проверить desktop при 1680 × 1050 и 1920 × 1080, меньшие окна, масштаб 125%, смартфон в обеих ориентациях. Сохранить читаемость длинных имён, доступность клавиатурой и отсутствие горизонтального переполнения.

## 17. Тестирование, критерии приёмки и итоговый отчёт

Руководствоваться TESTING.md. Использовать изолированные тестовые каталоги, фикстуры и тестовую базу. Не изменять реальную медиатеку ради тестирования, не запускать оплачиваемую модель в автоматизированных тестах.

Обязательные проверки перенесённой конфигурации:

- Пункт настройки медиатеки отсутствует в боковой панели; остальные пункты работают.
- Из единого окна доступны выбор, изменение, отключение папки, добавление и удаление исключений, пустой список, несколько исключений и длинные пути.
- Сохранённые ранее корневая папка и исключения остаются доступными после обновления приложения; отмена выбора каталога не повреждает настройки.
- Ошибки валидации путей, дубликаты, недопустимые исключения и ошибки сохранения корректно обрабатываются согласно действующим правилам.
- «Применить» сохраняет область и параметры без непосредственного запуска. «Отмена» не сохраняет черновик. Ручной запуск при неприменённом изменении области заблокирован с объяснением. Отключение папки не удаляет файлы или записи каталога.
- На мобильном устройстве выбираются каталоги сервера, а не смартфона. Проверить достижимость кнопок и отсутствие переполнения.

Обязательные проверки синхронизации:

1. Кнопка главного экрана открывает единое окно без запуска синхронизации; отдельное окно настройки из боковой панели больше недоступно.
2. Форматы и флажки реально влияют на обнаружение файлов; выключенные форматы не сканируются как самостоятельные медиаобъекты.
3. DVD/Blu-ray не порождают дубли из внутренних файлов; проверена обработка незавершённых загрузок.
4. «Применить» сохраняет настройки между открытиями и перезапусками, не запускает сеанс.
5. Ручной сеанс использует текущие параметры; неприменённые изменения не становятся настройками по умолчанию.
6. «Отмена» отбрасывает только неприменённые изменения.
7. Планировщик применяет сохранённый интервал, корректно отключается и не допускает параллельных сеансов.
8. Прогресс и журнал основаны на реальных данных; сворачивание и повторное открытие не теряют состояние.
9. Отмена и ошибки не выдаются за успешное завершение; недоступный диск и неполный обход не приводят к ложному удалению файлов из учёта.
10. Отчёт показывает фактические счётчики и отдельный список неправильных имён.
11. Кнопка «Добавить в библиотеку» передаёт весь список и запускает именно существующий сервис; пустой список не показывает кнопку. Проверить это с заглушкой сервиса без расходов API.
12. Сохранены пользовательские данные и физические файлы; сканирование не запускает ИИ.
13. Интерфейс адаптивен, сборка Frontend и регрессионные тесты проходят.

По возможности использовать автоматизированные проверки DOM, размеров, переполнения и снимки интерфейса. Не заявлять о визуальной проверке, если выполнялись только программные тесты.

После завершения представить краткий отчёт: изменённые файлы, использованные существующие компоненты, архитектурные решения, выполненные проверки и оставшиеся ограничения. Актуализировать документацию проекта только в части реально реализованных изменений.

Главный критерий: пользователь из единого окна настраивает расположение медиатеки и управляет параметрами синхронизации, наблюдает реальный процесс и может одним действием передать нетипизированные имена существующему сервису добавления в библиотеку. Не расширять задачу несогласованными функциями.


[before-image]: data:image/png;base64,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

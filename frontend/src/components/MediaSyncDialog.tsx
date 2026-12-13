import { useRef, useState } from 'react'
import { availabilityLabels } from '../data/catalogFilters'
import {
  activeMediaSync, browseMediaFolders, cancelMediaSync, getMediaSyncSettings, runMediaSync, saveMediaSyncSettings,
  type MediaFolders, type MediaSyncJob, type MediaSyncSettings, type MediaSyncStatus, type MediaSyncSummary,
} from '../data/librarianApi'
import MediaSyncProgress from './MediaSyncProgress'
import './MediaSyncDialog.css'

interface Props {
  onCatalogRefresh: () => void
  onSelectStatus: (status: MediaSyncStatus) => void
}

export default function MediaSyncDialog({ onCatalogRefresh, onSelectStatus }: Props) {
  const [open, setOpen] = useState(false)
  const [mediaRoot, setMediaRoot] = useState('')
  const [mediaExclusions, setMediaExclusions] = useState<string[]>([])
  const [mediaPicker, setMediaPicker] = useState<'root' | 'exclude' | null>(null)
  const [mediaFolders, setMediaFolders] = useState<MediaFolders | null>(null)
  const [isMediaSettingsBusy, setIsMediaSettingsBusy] = useState(false)
  const [mediaSettingsMessage, setMediaSettingsMessage] = useState('')
  const [isMediaSyncing, setIsMediaSyncing] = useState(false)
  const mediaPolling = useRef(false)
  const [mediaSyncMessage, setMediaSyncMessage] = useState('')
  const [mediaJob, setMediaJob] = useState<MediaSyncJob | null>(null)
  const [mediaItems, setMediaItems] = useState<MediaSyncJob['items']>([])
  const [mediaStopping, setMediaStopping] = useState(false)
  const [summary, setSummary] = useState<MediaSyncSummary | null>(null)
  const [showCopies, setShowCopies] = useState(false)
  const [saved, setSaved] = useState<MediaSyncSettings | null>(null)
  const dirty = saved !== null && (saved.root !== mediaRoot || saved.excluded.join('\n') !== mediaExclusions.join('\n'))

  const openMediaSettings = async () => {
    setOpen(true)
    setSaved(null)
    setSummary(null)
    setShowCopies(false)
    setMediaSyncMessage('')
    setMediaRoot('')
    setMediaExclusions([])
    setMediaSettingsMessage('')
    setIsMediaSettingsBusy(true)
    try {
      const [settings, active] = await Promise.all([getMediaSyncSettings(), activeMediaSync()])
      if (active) void syncMedia(active)
      setSaved(settings)
      setMediaRoot(settings.root)
      setMediaExclusions(settings.excluded)
    } catch (error) {
      setMediaSettingsMessage(error instanceof Error ? error.message : 'Настройки недоступны.')
    } finally {
      setIsMediaSettingsBusy(false)
    }
  }

  const loadMediaFolders = async (path: string | null) => {
    setIsMediaSettingsBusy(true)
    setMediaSettingsMessage('')
    try {
      setMediaFolders(await browseMediaFolders(path))
    } catch (error) {
      setMediaSettingsMessage(error instanceof Error ? error.message : 'Папка недоступна.')
    } finally {
      setIsMediaSettingsBusy(false)
    }
  }

  const openMediaPicker = (mode: 'root' | 'exclude') => {
    setMediaPicker(mode)
    setMediaFolders(null)
    void loadMediaFolders(mode === 'exclude' ? mediaRoot : null)
  }

  const saveMediaSettings = async (root: string, excluded: string[]) => {
    setIsMediaSettingsBusy(true)
    setMediaSettingsMessage('')
    try {
      const settings = await saveMediaSyncSettings({ root, excluded })
      setSaved(settings)
      setMediaRoot(settings.root)
      setMediaExclusions(settings.excluded)
      setMediaPicker(null)
      setMediaSettingsMessage('Настройки сохранены.')
    } catch (error) {
      setMediaSettingsMessage(error instanceof Error ? error.message : 'Не удалось сохранить настройки.')
    } finally {
      setIsMediaSettingsBusy(false)
    }
  }

  const syncMedia = async (existing?: MediaSyncJob) => {
    if (mediaPolling.current) return
    mediaPolling.current = true
    setIsMediaSyncing(true)
    setMediaSyncMessage('Проверяем папку медиатеки…')
    setMediaJob(null)
    setMediaItems([])
    setMediaStopping(false)
    setSummary(null)
    setShowCopies(false)
    let filesSaved = existing?.progress.phase === 'metadata'
    try {
      const result = await runMediaSync((job) => {
        if (job.progress.phase === 'metadata') filesSaved = true
        setMediaJob(job)
        if (job.items.length) setMediaItems((items) => items.concat(job.items))
      }, existing)
      if (!result) {
        setMediaSyncMessage(filesSaved
          ? 'Заполнение карточек остановлено. Статусы файлов сохранены.'
          : 'Синхронизация остановлена.')
        if (filesSaved) onCatalogRefresh()
      } else if (Object.keys(result.errors).length) {
        setMediaSyncMessage(`Не удалось проверить папки: ${Object.keys(result.errors).join(', ')}.`)
      } else {
        setMediaSyncMessage('')
        setSummary(result.summary)
        onCatalogRefresh()
      }
    } catch (error) {
      setMediaSyncMessage(error instanceof Error ? error.message : 'Синхронизация не завершилась.')
    } finally {
      setIsMediaSyncing(false)
      mediaPolling.current = false
    }
  }

  const stopMediaSync = async () => {
    if (!mediaJob) return
    setMediaStopping(true)
    try {
      await cancelMediaSync(mediaJob.job_id)
    } catch (error) {
      setMediaStopping(false)
      setMediaSyncMessage(error instanceof Error ? error.message : 'Не удалось запросить остановку.')
    }
  }

  return <>
    <button type="button" className="library-import-button"
      onClick={() => isMediaSyncing ? setOpen(true) : void openMediaSettings()}>
      {isMediaSyncing ? 'Синхронизация…' : 'Синхронизация медиатеки'}
    </button>
      {open && (
        <dialog className="settings-modal media-sync-dialog" aria-labelledby="media-settings-title"
          ref={(element) => { if (element && !element.open) element.showModal() }}
          onCancel={(event) => { event.preventDefault(); setOpen(false) }}>
            <button type="button" className="movie-modal-close" aria-label="Закрыть синхронизацию"
              onClick={() => setOpen(false)}>×</button>
            <h2 id="media-settings-title">{summary ? (showCopies ? 'Без корректного CL' : 'Синхронизация завершена') : 'Синхронизация медиатеки'}</h2>
            {isMediaSyncing ? <MediaSyncProgress job={mediaJob} items={mediaItems} stopping={mediaStopping}
              onStop={() => void stopMediaSync()} /> : summary ? (
              <SyncSummary summary={summary} showCopies={showCopies} onShowCopies={setShowCopies}
                onSelect={(status) => { onSelectStatus(status); setOpen(false) }} onDone={() => setOpen(false)} />
            ) : <div className="media-sync-settings">
              <section className="media-sync-section" aria-labelledby="media-root-title">
                <h3 id="media-root-title">Папка медиатеки</h3>
                <div className="media-root-row">
                  <span className="media-folder-icon" aria-hidden="true" />
                  <div>
                    <p className="media-sync-note">{!saved && isMediaSettingsBusy ? 'Загружаем настройки…'
                      : mediaRoot ? (mediaRoot === saved?.root ? 'Подключена' : 'Выбрана, ожидает сохранения') : 'Не подключена'}</p>
                    {mediaRoot && <p>{mediaRoot}</p>}
                  </div>
                </div>
                <div className="media-sync-inline-actions">
                  <button type="button" disabled={isMediaSettingsBusy} onClick={() => openMediaPicker('root')}>
                    {mediaRoot ? 'Сменить папку' : 'Подключить папку'}
                  </button>
                  {mediaRoot && <button type="button" disabled={isMediaSettingsBusy}
                    onClick={() => { setMediaRoot(''); setMediaExclusions([]); setMediaSettingsMessage('') }}>
                    Отключить папку
                  </button>}
                </div>
              </section>
              <section className="media-sync-section" aria-labelledby="media-exclusions-title">
                <div className="media-sync-section-heading">
                  <h3 id="media-exclusions-title">Исключения</h3>
                  <button type="button" disabled={!mediaRoot || isMediaSettingsBusy}
                    aria-label="Добавить исключение" onClick={() => openMediaPicker('exclude')}>Добавить</button>
                </div>
                <p className="media-sync-note">Эти папки пропускаются при проверке медиатеки.</p>
                {mediaExclusions.length > 0 ? <ul className="media-exclusions-list">
                  {mediaExclusions.map((path) => (
                    <li key={path}>
                      <span className="media-folder-icon" aria-hidden="true" />
                      <span>{path}</span>
                      <button type="button" disabled={isMediaSettingsBusy} title="Убрать исключение"
                        aria-label={`Убрать исключение: ${path}`}
                        onClick={() => { setMediaExclusions(mediaExclusions.filter((item) => item !== path)); setMediaSettingsMessage('') }}>×</button>
                    </li>
                  ))}
                </ul> : <p className="media-sync-note">Исключений нет.</p>}
              </section>
              <footer className="media-sync-footer">
                <p className="media-sync-message" role="status">{mediaSettingsMessage || (dirty ? 'Примените изменения перед запуском.' : '')}</p>
                <div className="configurator-actions">
                  <button type="button" className="configurator-secondary" disabled={!dirty || isMediaSettingsBusy}
                    onClick={() => void saveMediaSettings(mediaRoot, mediaExclusions)}>Применить настройки</button>
                  <button type="button" className="configurator-primary" disabled={!mediaRoot || !saved || dirty || isMediaSettingsBusy}
                    onClick={() => void syncMedia()}>Запустить синхронизацию</button>
                </div>
              </footer>
            </div>}
            {mediaSyncMessage && <p className="media-sync-message" role="status">{mediaSyncMessage}</p>}
        </dialog>
      )}

      {mediaPicker && (
        <dialog className="settings-modal media-folder-picker" aria-labelledby="media-picker-title"
          ref={(element) => { if (element && !element.open) element.showModal() }}
          onCancel={(event) => { event.preventDefault(); if (!isMediaSettingsBusy) setMediaPicker(null) }}>
          <h2 id="media-picker-title">{mediaPicker === 'exclude' ? 'Выберите папку для исключения' : 'Выберите папку медиатеки'}</h2>
          <div className="media-folder-address">
            <button type="button" aria-label="На уровень выше" title="На уровень выше"
              disabled={isMediaSettingsBusy || !mediaFolders?.path || (mediaPicker === 'exclude' && mediaFolders.path === mediaRoot)}
              onClick={() => void loadMediaFolders(mediaFolders?.parent ?? null)}>↑</button>
            <p title={mediaFolders?.path ?? undefined}>{mediaFolders?.path ?? 'Этот компьютер'}</p>
          </div>
          <div className="media-folder-list" aria-label="Доступные папки" aria-busy={isMediaSettingsBusy}>
            {mediaFolders?.folders.map((folder) => (
              <button type="button" className="media-folder-row" key={folder.path} disabled={isMediaSettingsBusy}
                onClick={() => void loadMediaFolders(folder.path)}>
                <span className={mediaFolders.path ? 'media-folder-icon' : 'media-drive-icon'} aria-hidden="true" />
                <span>{folder.name}</span>
                <span className="media-folder-arrow" aria-hidden="true">›</span>
              </button>
            ))}
            {mediaFolders?.folders.length === 0 && !isMediaSettingsBusy && <p>В этой папке нет подпапок.</p>}
            {isMediaSettingsBusy && <p role="status">Открываем папку…</p>}
            {mediaSettingsMessage && <p className="media-sync-message" role="status">{mediaSettingsMessage}</p>}
          </div>
          <div className="configurator-actions">
            <button type="button" className="configurator-secondary" disabled={isMediaSettingsBusy}
              onClick={() => setMediaPicker(null)}>Отмена</button>
            <button type="button" className="configurator-primary"
              disabled={isMediaSettingsBusy || !mediaFolders?.path || (mediaPicker === 'exclude' && mediaFolders.path === mediaRoot)}
              onClick={() => {
                const path = mediaFolders?.path
                if (!path) return
                if (mediaPicker === 'root') {
                  if (path !== mediaRoot) setMediaExclusions([])
                  setMediaRoot(path)
                } else {
                  setMediaExclusions([...new Set([...mediaExclusions, path])])
                }
                setMediaPicker(null)
                setMediaSettingsMessage('')
              }}>{mediaPicker === 'root' ? 'Выбрать папку' : 'Исключить папку'}</button>
          </div>
        </dialog>
      )}

  </>
}

const summaryStatuses: MediaSyncStatus[] = ['available', 'downloading']
const metadataLabels = {
  updated: 'Дополнено',
  incomplete: 'Остались неполными',
  failed: 'Ошибка сверки с TMDB',
  deferred: 'Отложено',
} as const

function SyncSummary({ summary, showCopies, onShowCopies, onSelect, onDone }: {
  summary: MediaSyncSummary
  showCopies: boolean
  onShowCopies: (open: boolean) => void
  onSelect: (status: MediaSyncStatus) => void
  onDone: () => void
}) {
  if (showCopies) return <>
    {summary.uncatalogued.length === 0 ? <p>Таких копий нет.</p> :
      <ul className="media-summary-list" aria-label="Копии без корректного CL" tabIndex={0}>
        {summary.uncatalogued.map((copy) => <li key={copy.path}>
          <strong>{copy.name}</strong>
          {copy.path !== copy.name && <span>{copy.path}</span>}
          <span>{copy.reason === 'unknown_id' ? 'Идентификатор не найден в каталоге' : 'Имя вне стандарта'}</span>
        </li>)}
      </ul>}
    <div className="configurator-actions">
      <button type="button" className="configurator-secondary" onClick={() => onShowCopies(false)}>К сводке</button>
    </div>
  </>

  const metadata = summary.metadata
  const metadataRows = metadata ? (Object.keys(metadataLabels) as Array<keyof typeof metadataLabels>)
    .filter(key => metadata[key] > 0) : []
  return <>
    {summary.limited && <p>Для копий вне проверенных папок сохранён прежний статус.</p>}
    <div className="media-summary-grid">
      {summaryStatuses.map((status) => <button type="button" key={status} onClick={() => onSelect(status)}>
        <strong>{summary.counts[status]}</strong>
        <span>{status === 'downloading' ? 'Загружаются' : availabilityLabels[status]}</span>
        <small>Фильмы</small>
      </button>)}
      <button type="button" onClick={() => onShowCopies(true)}>
        <strong>{summary.uncatalogued.length}</strong>
        <span>Без корректного CL</span>
        <small>Копии</small>
      </button>
    </div>
    {metadata && metadataRows.length > 0 && (
      <section className="media-sync-section media-metadata-summary" aria-labelledby="media-metadata-title">
        <h3 id="media-metadata-title">Заполнение карточек из TMDB</h3>
        <dl>
          {metadataRows.map(key => <div key={key}><dt>{metadataLabels[key]}</dt><dd>{metadata[key]}</dd></div>)}
        </dl>
      </section>
    )}
    <div className="configurator-actions">
      <button type="button" className="configurator-primary" onClick={onDone}>Готово</button>
    </div>
  </>
}

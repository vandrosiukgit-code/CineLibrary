import type { MediaSyncJob } from '../data/librarianApi'

interface Props {
  job: MediaSyncJob | null
  items: MediaSyncJob['items']
  stopping: boolean
  onStop: () => void
}

export default function MediaSyncProgress({ job, items, stopping, onStop }: Props) {
  const phase = job?.progress.phase ?? 'scanning'
  const labels = {
    scanning: 'Обход папок', matching: 'Сверка с каталогом', saving: 'Сохранение',
    metadata: 'Заполнение карточек из TMDB', done: 'Проверка завершена',
  }
  return <section aria-label="Ход синхронизации" className="media-sync-section media-sync-progress">
    <label htmlFor="media-sync-progress">{labels[phase]}</label>
    <progress id="media-sync-progress"
      max={job?.discovered || 1} value={phase === 'scanning' || phase === 'metadata' ? undefined : job?.progress.processed} />
    <span>{phase === 'scanning' ? `Обнаружено копий: ${job?.discovered ?? 0}`
      : phase === 'metadata' ? 'Статусы файлов сохранены.'
        : `Проверено копий: ${job?.progress.processed ?? 0} из ${job?.discovered ?? 0}`}</span>
    {items.length > 0 && <ol className="media-summary-list" aria-label="Найденные копии" tabIndex={0}>
      {items.map((item, i) => <li key={i}>{item.name}{item.standard ? '' : ' · Вне стандарта'}</li>)}
    </ol>}
    <div className="configurator-actions">
      <button type="button" className="configurator-stop" disabled={!job || stopping || job.status === 'stopping'} onClick={onStop}>
        {stopping || job?.status === 'stopping' ? 'Останавливается…' : 'Остановить'}
      </button>
    </div>
  </section>
}

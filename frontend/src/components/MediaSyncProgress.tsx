import type { MediaSyncJob } from '../data/librarianApi'

interface Props {
  job: MediaSyncJob | null
  items: MediaSyncJob['items']
  stopping: boolean
  onStop: () => void
}

export default function MediaSyncProgress({ job, items, stopping, onStop }: Props) {
  const phase = job?.progress.phase ?? 'scanning'
  const labels = { scanning: 'Обход папок', matching: 'Сверка с каталогом', saving: 'Сохранение', done: 'Проверка завершена' }
  return <section aria-label="Ход синхронизации" className="media-sync-settings">
    <label htmlFor="media-sync-progress">{labels[phase]}</label>
    <progress id="media-sync-progress" style={{ width: '100%', accentColor: 'var(--gold, #cda263)' }}
      max={job?.discovered || 1} value={phase === 'scanning' ? undefined : job?.progress.processed} />
    <span>{phase === 'scanning' ? `Обнаружено копий: ${job?.discovered ?? 0}`
      : `Проверено копий: ${job?.progress.processed ?? 0} из ${job?.discovered ?? 0}`}</span>
    <button type="button" disabled={!job || stopping || job.status === 'stopping'} onClick={onStop}>
      {stopping || job?.status === 'stopping' ? 'Останавливается…' : 'Остановить'}
    </button>
    {items.length > 0 && <ol aria-label="Найденные копии" style={{ maxHeight: '16rem', overflow: 'auto', overflowWrap: 'anywhere' }}>
      {items.map((item, i) => <li key={i}>{item.name}{item.standard ? '' : ' · Вне стандарта'}</li>)}
    </ol>}
  </section>
}

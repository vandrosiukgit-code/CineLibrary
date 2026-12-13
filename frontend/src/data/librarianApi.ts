const LIBRARY_IMPORT_URL = '/api/agents/movie-librarian-1/library-import'
const API_URL = `${LIBRARY_IMPORT_URL}/jobs`
const MEDIA_SYNC_URL = '/api/agents/movie-librarian-1/media-sync'

export interface MediaSyncSettings {
  root: string
  excluded: string[]
}

export interface MediaFolders {
  path: string | null
  parent: string | null
  folders: Array<{ name: string; path: string }>
}

export async function browseMediaFolders(path: string | null): Promise<MediaFolders> {
  const query = path === null ? '' : `?${new URLSearchParams({ path })}`
  const response = await fetch(`${MEDIA_SYNC_URL}/folders${query}`)
  if (!response.ok) throw await readError(response, 'Не удалось открыть папку')
  return response.json()
}

export async function getMediaSyncSettings(): Promise<MediaSyncSettings> {
  const response = await fetch(`${MEDIA_SYNC_URL}/settings`)
  if (!response.ok) throw await readError(response, 'Не удалось открыть настройки медиатеки')
  return response.json()
}

export async function saveMediaSyncSettings(settings: MediaSyncSettings): Promise<MediaSyncSettings> {
  const response = await fetch(`${MEDIA_SYNC_URL}/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  })
  if (!response.ok) throw await readError(response, 'Не удалось сохранить настройки медиатеки')
  return response.json()
}

export type MediaSyncStatus = 'available' | 'downloading'

export interface MediaSyncSummary {
  counts: Record<MediaSyncStatus, number>
  uncatalogued: Array<{ name: string; path: string; reason: 'unknown_id' | 'invalid_name' }>
  limited: boolean
  metadata?: { updated: number; incomplete: number; failed: number; deferred: number }
}

export interface MediaSyncJob {
  job_id: string
  status: 'pending' | 'running' | 'stopping' | 'completed' | 'failed' | 'cancelled'
  progress: { phase: 'scanning' | 'matching' | 'saving' | 'metadata' | 'done'; processed: number; limited?: boolean }
  discovered: number
  items: Array<{ name: string; standard: boolean }>
  result: { matched: number; pending: string[]; errors: Record<string, string>; summary: MediaSyncSummary } | null
  error: string | null
}

export async function cancelMediaSync(jobId: string) {
  const response = await fetch(`${MEDIA_SYNC_URL}/jobs/${jobId}/cancel`, { method: 'POST' })
  if (!response.ok) throw await readError(response, 'Не удалось остановить проверку')
}

export async function activeMediaSync(): Promise<MediaSyncJob | null> {
  const response = await fetch(`${MEDIA_SYNC_URL}/jobs/active`, { cache: 'no-store' })
  if (!response.ok) throw await readError(response, 'Не удалось проверить состояние синхронизации')
  return response.json()
}

export async function runMediaSync(onUpdate: (job: MediaSyncJob) => void, existing?: MediaSyncJob) {
  let job: MediaSyncJob
  if (existing) {
    job = existing
  } else {
    const response = await fetch(`${MEDIA_SYNC_URL}/jobs`, { method: 'POST' })
    if (!response.ok) throw await readError(response, 'Не удалось запустить синхронизацию')
    job = await response.json()
  }
  let after = 0
  while (true) {
    onUpdate(job)
    after += job.items.length
    if (job.status === 'cancelled') return null
    if (job.status === 'failed') throw new Error(job.error || 'Проверка не завершилась')
    if (after >= job.discovered) {
      if (job.status === 'completed' && job.result) return job.result
      await new Promise((resolve) => window.setTimeout(resolve, 350))
    }
    const update = await fetch(`${MEDIA_SYNC_URL}/jobs/${job.job_id}?after=${after}`, { cache: 'no-store' })
    if (!update.ok) throw await readError(update, 'Не удалось получить ход синхронизации')
    job = await update.json()
  }
}

export interface LibraryImportLog {
  sequence: number
  createdAt: string
  message: string
}

export interface LibraryImportItem {
  inputText: string
  status: 'imported' | 'updated' | 'ambiguous' | 'not_found' | 'failed'
  movieId: number | null
  title: string | null
  issues: string[]
  candidates: LibraryImportCandidate[]
}

export interface LibraryImportCandidate {
  tmdbId: number
  originalTitle: string
  releaseYear: number | null
}

export interface LibraryImportJob {
  jobId: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
  logs: LibraryImportLog[]
  result: { items: LibraryImportItem[] } | null
  error: string | null
}

async function readError(response: Response, fallback: string) {
  const body = (await response.json().catch(() => null)) as
    | { detail?: string }
    | null
  return new Error(body?.detail || fallback)
}

export async function startLibraryImport(text: string): Promise<LibraryImportJob> {
  const response = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  })
  if (!response.ok) throw await readError(response, 'Не удалось запустить добавление фильмов')
  return (await response.json()) as LibraryImportJob
}

export async function startCandidateLibraryImport(
  tmdbIds: number[],
): Promise<LibraryImportJob> {
  const response = await fetch(`${LIBRARY_IMPORT_URL}/candidates/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tmdbIds }),
  })
  if (!response.ok) throw await readError(response, 'Не удалось запустить добавление выбранных фильмов')
  return (await response.json()) as LibraryImportJob
}

export async function loadLibraryImport(jobId: string): Promise<LibraryImportJob> {
  const response = await fetch(`${API_URL}/${jobId}`)
  if (!response.ok) throw await readError(response, 'Не удалось получить состояние импорта')
  return (await response.json()) as LibraryImportJob
}

export async function cancelLibraryImport(jobId: string): Promise<LibraryImportJob> {
  const response = await fetch(`${API_URL}/${jobId}/cancel`, { method: 'POST' })
  if (!response.ok) throw await readError(response, 'Не удалось остановить импорт')
  return (await response.json()) as LibraryImportJob
}

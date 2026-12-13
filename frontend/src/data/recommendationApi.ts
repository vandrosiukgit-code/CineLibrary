import type { FilmographyWork } from './personApi'
import type { AvailabilityStatus } from './movieCatalog'

const API_URL = '/api/agents/movie-recommender'

export interface ReferenceMovie {
  mediaType: 'movie' | 'tv'
  tmdbId: number
  relation: 'similar' | 'avoid'
  note?: string
}

export interface RecommendationProfileAvailability {
  personalPreferences: boolean
  libraryDnaProfile: boolean
}

export interface RecommendationProfileOptions {
  usePersonalPreferences: boolean
  useLibraryDnaProfile: boolean
}

export interface RecommendationConstraints {
  tagIds: string[]
  note: string
  category: 'movie' | 'tv' | 'doc' | null
  yearFrom: number | null
  yearTo: number | null
  country: string | null
  originalLanguage: string | null
  ageRating: { country: string; rating: string } | null
  minTmdbRating: number | null
  allowPreviouslyWatched: boolean
}

export interface RecommendationTag {
  id: string
  group: string
  label: string
  description: string
  mode: 'prefer' | 'exclude'
}

export interface RecommendationTagDictionary {
  groups: Record<string, string>
  tags: RecommendationTag[]
  builtinPresets?: RecommendationPresetSnapshot[]
}

export interface RecommendationPresetSnapshot {
  id: string
  name: string
  constraints: RecommendationConstraints
}

export interface PersonalRecommendationPreset extends RecommendationPresetSnapshot {
  schemaVersion: number
  staleTagIds: string[]
  staleFields: string[]
}

export interface RecommendationConstraintOptions {
  countries: Record<string, string | null>
  languages: Record<string, string | null>
  certifications: Record<string, string[]>
  certificationsByType?: Record<'movie' | 'tv', Record<string, string[]>>
}

export interface RecommendationRequest extends RecommendationProfileOptions {
  wish: string
  references: ReferenceMovie[]
  genres: { required: number[]; preferred: number[]; excluded: number[] }
  constraints: RecommendationConstraints
  limit: number
}

export type RecommendationExperience =
  | 'relax' | 'cheer_up' | 'comfort' | 'escape' | 'immerse' | 'adventure'
  | 'surprise' | 'tension' | 'think' | 'inspire' | 'move' | 'aesthetic'

export interface ConfiguratorRecommendationRequest {
  schemaVersion: 2
  emotional: {
    wish: string
    tagIds: string[]
    experiences: RecommendationExperience[]
    emotionalLoad: 1 | 2 | 3 | 4 | 5 | null
    intellectualLoad: 1 | 2 | 3 | 4 | 5 | null
    aftertaste: string
    avoid: string
  }
  technical: Omit<RecommendationRequest, 'wish' | 'limit'> & {
    searchScope?: 'all' | 'library'
    availability?: 'on_disk' | 'off_disk' | null
    categories?: ('movie' | 'tv' | 'doc')[] | null
    subgenres?: string[] | null
    acknowledgedUnverifiedTags: string[]
  }
  limit: number
  acknowledgedTextExclusions?: RecommendationTextExclusion[]
}

export type SessionMoodScale = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10

export type MoodSelections = Record<'impressions' | 'atmosphere' | 'humor' | 'aftertaste' | 'unwanted', string[]>

export interface ConfiguratorRecommendationRequestV3
  extends Omit<ConfiguratorRecommendationRequest, 'schemaVersion' | 'emotional'> {
  schemaVersion: 3
  emotional: Omit<ConfiguratorRecommendationRequest['emotional'], 'emotionalLoad' | 'intellectualLoad'> & {
    emotionalLoad: SessionMoodScale | null
    intellectualLoad: SessionMoodScale | null
    humorAmount: SessionMoodScale | null
    optimism: SessionMoodScale | null
    selections: MoodSelections
  }
}

interface RecommendationTextExclusion {
  source: 'wish' | 'note'
  text: string
}

export type ConfiguratorPresetSettings =
  | { kind: 'emotional'; settings: ConfiguratorRecommendationRequest['emotional'] }
  | { kind: 'emotional'; scaleVersion: 3; settings: ConfiguratorRecommendationRequestV3['emotional'] }
  | { kind: 'technical'; settings: ConfiguratorRecommendationRequest['technical'] }

export interface ConfiguratorPreset {
  id: string
  name: string
  preset: ConfiguratorPresetSettings
  schemaVersion: 2 | 3
  origin: 'user' | 'ai'
  version: number
  createdAt: string
  updatedAt: string
  legacySourceId: string | null
  generationId: string | null
  aiDetails: { description: string; rationale: string; evidence: Pick<ReferenceMovie, 'mediaType' | 'tmdbId'>[] } | null
  staleTagIds: string[]
  staleFields: string[]
}

export interface SuggestedMovie {
  title: string
  originalTitle: string | null
  releaseYear: number | null
  relevance: number
  reason: string
}

export interface TemporaryPerson {
  tmdbId: number
  name: string
  displayName: string
  profileUrl: string | null
  inPeopleDatabase: boolean
}

export interface TemporaryMovieCard {
  title: string
  originalTitle: string
  releaseYear: number
  tmdbId: number
  runtimeMinutes: number | null
  overview: string | null
  posterUrl: string | null
  genres: Array<{ canonicalName: string; displayName: string }>
  tmdbRating: number | null
}

export interface TemporaryRecommendation {
  id: string
  tmdbId?: number | null
  suggestion: SuggestedMovie
  status: 'draft_ready' | 'already_exists' | 'ambiguous' | 'not_found' | 'failed'
  movie: TemporaryMovieCard | null
  existingMovieId: number | null
  people: TemporaryPerson[]
  issues: string[]
  scoreExplanation?: string | null
  canRequestDownload?: boolean
  availability?: AvailabilityStatus | null
  mediaType?: 'movie' | 'tv'
  work?: FilmographyWork | null
  breakdown?: {
    chefPick: boolean
    wishScore: number | null
    referenceScore: number | null
    preferredGenreBonus?: number
    matches: Array<{ label: string; score: number | null; detail: string }>
    summary: string
  } | null
}

export interface RecommendationResponse {
  sessionId: string
  tasteProfile: Record<string, unknown>
  prompt: string
  movies: TemporaryRecommendation[]
  shortfallReasons?: string[]
}

export interface RecommendationJobLog {
  sequence: number
  createdAt: string
  message: string
}

export interface RecommendationJob {
  jobId: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
  logs: RecommendationJobLog[]
  result: RecommendationResponse | null
  error: string | null
}

export class RecommendationApiError extends Error {
  readonly status: number
  readonly unverifiedTextExclusions: RecommendationTextExclusion[] | undefined

  constructor(message: string, status: number, unverifiedTextExclusions?: RecommendationTextExclusion[]) {
    super(message)
    this.status = status
    this.unverifiedTextExclusions = unverifiedTextExclusions
  }
}

async function readError(response: Response, fallback: string): Promise<RecommendationApiError> {
  const body = (await response.json().catch(() => null)) as
    | { detail?: string | { msg?: string }[] | {
      code: string; message: string; exclusions: RecommendationTextExclusion[]
    } }
    | null
  const detail = body?.detail
  if (typeof detail === 'string') return new RecommendationApiError(detail || fallback, response.status)
  if (detail && !Array.isArray(detail) && detail.code === 'unverified_text_exclusions') {
    return new RecommendationApiError(detail.message, response.status, detail.exclusions)
  }
  const messages = Array.isArray(detail) ? [...new Set(detail.map(item => item.msg).filter(Boolean))] : []
  return new RecommendationApiError(messages.length ? messages.join('. ') : fallback, response.status)
}

export async function loadRecommendationConstraintOptions(signal: AbortSignal): Promise<RecommendationConstraintOptions> {
  const response = await fetch(`${API_URL}/constraint-options`, { signal })
  if (!response.ok) throw await readError(response, 'Не удалось загрузить справочники TMDB')
  return (await response.json()) as RecommendationConstraintOptions
}

export async function loadRecommendationConstraintTags(signal: AbortSignal): Promise<RecommendationTagDictionary> {
  const response = await fetch(`${API_URL}/constraint-tags`, { signal })
  if (!response.ok) throw await readError(response, 'Не удалось загрузить теги ограничений')
  return (await response.json()) as RecommendationTagDictionary
}

export async function loadRecommendationPresets(
  kind: ConfiguratorPresetSettings['kind'],
  signal: AbortSignal,
): Promise<Array<PersonalRecommendationPreset | ConfiguratorPreset>> {
  const response = await fetch(`${API_URL}/configurator-presets?kind=${kind}`, { signal })
  if (!response.ok) throw await readError(response, 'Не удалось загрузить личные пресеты')
  return (await response.json()) as Array<PersonalRecommendationPreset | ConfiguratorPreset>
}

export async function saveRecommendationPreset(
  input: { name: string; preset?: ConfiguratorPresetSettings }, id?: string,
): Promise<ConfiguratorPreset> {
  const response = await fetch(`${API_URL}/configurator-presets${id ? '/' + encodeURIComponent(id) : ''}`, {
    method: id ? 'PATCH' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) throw await readError(response, 'Не удалось сохранить пресет')
  return (await response.json()) as ConfiguratorPreset
}

export async function deleteRecommendationPreset(id: string): Promise<void> {
  const response = await fetch(`${API_URL}/configurator-presets/${encodeURIComponent(id)}`, { method: 'DELETE' })
  if (!response.ok) throw await readError(response, 'Не удалось удалить пресет')
}

export async function loadRecommendationProfileAvailability(
  signal: AbortSignal,
): Promise<RecommendationProfileAvailability> {
  const response = await fetch(`${API_URL}/profile-availability`, { signal })
  if (!response.ok) {
    throw await readError(response, 'Не удалось проверить доступность профилей')
  }
  return (await response.json()) as RecommendationProfileAvailability
}

export async function startRecommendationJob(
  snapshot: RecommendationRequest | ConfiguratorRecommendationRequest | ConfiguratorRecommendationRequestV3,
  requestKey: string,
): Promise<RecommendationJob> {
  const response = await fetch(`${API_URL}/recommend/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestKey },
    body: JSON.stringify(snapshot),
  })
  if (!response.ok) {
    throw await readError(response, 'Не удалось запустить подбор фильмов')
  }
  return (await response.json()) as RecommendationJob
}
export async function loadRecommendationJob(
  jobId: string,
  signal?: AbortSignal,
): Promise<RecommendationJob> {
  const response = await fetch(`${API_URL}/recommend/jobs/${jobId}`, { signal })
  if (!response.ok) {
    throw await readError(response, 'Не удалось получить состояние подбора')
  }
  return (await response.json()) as RecommendationJob
}

export async function cancelRecommendationJob(
  jobId: string,
): Promise<RecommendationJob> {
  const response = await fetch(`${API_URL}/recommend/jobs/${jobId}/cancel`, {
    method: 'POST',
  })
  if (!response.ok) {
    throw await readError(response, 'Не удалось остановить подбор')
  }
  return (await response.json()) as RecommendationJob
}

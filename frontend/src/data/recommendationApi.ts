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
  category: 'movie' | 'tv' | 'doc' | null
  yearFrom: number | null
  yearTo: number | null
  country: string | null
  originalLanguage: string | null
  ageRating: { country: string; rating: string } | null
  minTmdbRating: number | null
  allowPreviouslyWatched: boolean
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

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

async function readError(response: Response, fallback: string): Promise<RecommendationApiError> {
  const body = (await response.json().catch(() => null)) as
    | { detail?: string | { msg?: string }[] }
    | null
  const detail = body?.detail
  if (typeof detail === 'string') return new RecommendationApiError(detail || fallback, response.status)
  const messages = Array.isArray(detail) ? [...new Set(detail.map(item => item.msg).filter(Boolean))] : []
  return new RecommendationApiError(messages.length ? messages.join('. ') : fallback, response.status)
}

export async function loadRecommendationConstraintOptions(signal: AbortSignal): Promise<RecommendationConstraintOptions> {
  const response = await fetch(`${API_URL}/constraint-options`, { signal })
  if (!response.ok) throw await readError(response, 'Не удалось загрузить справочники TMDB')
  return (await response.json()) as RecommendationConstraintOptions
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

export async function startRecommendationJob(snapshot: RecommendationRequest, requestKey: string): Promise<RecommendationJob> {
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

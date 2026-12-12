import type { AvailabilityStatus, GenreIdentity } from './movieCatalog'

const API_URL = '/api/people'

export interface FilmographyWork {
  mediaType: 'movie' | 'tv'
  tmdbMovieId: number
  title: string
  originalTitle: string
  releaseYear: number | null
  posterUrl: string | null
  voteAverage: number | null
  overview: string | null
  genres: string[]
  genreDetails?: GenreIdentity[]
}

export interface PersonFilmographyItem extends FilmographyWork {
  documentary: boolean
  localMovieId: number | null
  creditKind: 'cast' | 'crew'
  character: string | null
  department: string | null
  job: string | null
  inLibrary: boolean
  availability: AvailabilityStatus | null
}

export interface PersonRecord {
  id: number
  tmdbId: number
  name: string
  displayName: string
  alsoKnownAs: string[]
  biography: string
  birthday: string | null
  deathday: string | null
  placeOfBirth: string | null
  gender: number | null
  knownForDepartment: string | null
  profileUrl: string | null
  homepage: string | null
  imdbId: string | null
  wikidataId: string | null
  lastRefreshedAt: string
  nextRefreshAt: string
  filmography: PersonFilmographyItem[]
  filmographyUnavailable: boolean
}

export async function loadPerson(
  personId: number,
  signal?: AbortSignal,
): Promise<PersonRecord> {
  const response = await fetch(`${API_URL}/${personId}`, { signal })
  if (!response.ok) throw new Error('Не удалось загрузить карточку человека')
  return (await response.json()) as PersonRecord
}

export async function resolveMoviePerson(movieId: number, creditId: number, signal: AbortSignal): Promise<number> {
  const response = await fetch(`/api/movies/${movieId}/credits/${creditId}/person`, { method: 'POST', signal })
  if (!response.ok) {
    const error = await response.json().catch(() => null) as { detail?: string } | null
    throw new Error(error?.detail || 'Не удалось найти участника фильма.')
  }
  const result = await response.json() as { personId: number }
  return result.personId
}

export async function loadFilmographyWork(
  mediaType: FilmographyWork['mediaType'],
  tmdbId: number,
  signal: AbortSignal,
): Promise<FilmographyWork> {
  const response = await fetch(`${API_URL}/filmography/${mediaType}/${tmdbId}`, { signal })
  if (!response.ok) throw new Error('Не удалось загрузить сведения о произведении')
  return (await response.json()) as FilmographyWork
}

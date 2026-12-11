export type AvailabilityStatus = 'available' | 'downloading' | 'interrupted' | 'missing'

export type CreditType =
  | 'director'
  | 'writer'
  | 'cinematographer'
  | 'composer'
  | 'actor'
  | 'producer'
  | 'editor'
  | 'production_designer'
  | 'other'

export interface MovieCredit {
  id: number
  personId: number | null
  canonicalName: string
  displayName: string
  creditType: CreditType
  sortOrder: number
  character: string | null
  department: string | null
  job: string | null
}

export interface MovieGenre {
  id: number
  canonicalName: string
  displayName: string
  tmdbId?: number | null
}

export interface GenreIdentity {
  name: string
  canonicalName?: string
  tmdbId?: number | null
}

export interface MovieUserData {
  watched: boolean
  personalRating: number | null
  comment: string
  inWishlist: boolean
  tags: string[]
  tagCodes: string[]
}

export interface MovieRecord {
  sources: { sourceUrl: string }[]
  inLibrary: boolean
  hasPersonalMarks: boolean
  id: number
  title: string
  originalTitle: string
  releaseYear: number
  tmdbId: number | null
  imdbId: string | null
  runtimeMinutes: number | null
  originalLanguage: string | null
  overview: string
  posterUrl: string | null
  certificationCountry: string | null
  certificationRating: string | null
  imdbRating: number | null
  tmdbRating: number | null
  isNew: boolean
  genres: MovieGenre[]
  credits: MovieCredit[]
  productionCompanies: string[]
  availability: AvailabilityStatus
  userData: MovieUserData
}

export interface MovieUserDataUpdate {
  watched?: boolean
  personalRating?: number | null
  comment?: string
  inWishlist?: boolean
  tagCodes?: string[]
}

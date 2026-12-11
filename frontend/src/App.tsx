
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import { generateUUID } from './utils/generateUUID'
import {
  CatalogCategoryMenu, CatalogControls, CatalogGenresMenu, CatalogIcon, CatalogMenu, CatalogSortMenu,
} from './components/CatalogControls'
import {
  availabilityDescriptions, availabilityLabels, catalogAvailability, collectGenreOptions,
  compareCatalogNames, compareMovies, initialFilters, marksDescription,
  marksLabels, matchesCatalog, savedSort, watchLabels, type CatalogSort,
} from './data/catalogFilters'
import { ExternalAPIDialog, TelegramDialog } from './components/ConnectionSettings'
import { MovieDetailCard } from './components/MovieDetailCard'
import type { DownloadFeedback } from './components/DownloadReviewActions'
import { MoviePreview } from './components/MoviePreview'
import { PersonFilmography } from './components/PersonFilmography'
import { RecommendationResults } from './components/RecommendationResults'
import {
  DownloadDeliveryError,
  hasBlockingDownloadRequest,
  loadDownloadRequests,
  loadTasteTags,
  loadMovies,
  loadTmdbGenres,
  requestMoviesByTmdb,
  reviewDownload,
  saveUserData,
  type MovieView,
  type DownloadReviewDecision,
  type DownloadReviewItem,
  type TasteTagDefinition,
  type TmdbGenreDictionary,
} from './data/movieApi'
import type {
  MovieCredit,
  MovieUserDataUpdate,
  AvailabilityStatus,
} from './data/movieCatalog'
import {
  loadFilmographyWork,
  loadPerson,
  type PersonFilmographyItem,
  type PersonRecord,
} from './data/personApi'
import {
  cancelRecommendationJob,
  loadRecommendationJob,
  loadRecommendationConstraintOptions,
  loadRecommendationProfileAvailability,
  RecommendationApiError,
  startRecommendationJob,
  type RecommendationConstraintOptions,
  type RecommendationConstraints,
  type RecommendationJobLog,
  type RecommendationProfileAvailability,
  type RecommendationProfileOptions,
  type RecommendationRequest,
  type RecommendationResponse,
  type ReferenceMovie,
} from './data/recommendationApi'
import {
  cancelLibraryImport,
  loadLibraryImport,
  startCandidateLibraryImport,
  startLibraryImport,
  type LibraryImportItem,
  type LibraryImportLog,
  type MediaSyncStatus,
} from './data/librarianApi'
import MediaSyncDialog from './components/MediaSyncDialog'
import {
  CineLibraryWordmark,
  getTypographyVariant,
} from './components/TypographyPreview'

const personDepartmentNames: Record<string, string> = {
  Acting: 'Актёрское мастерство', Directing: 'Режиссура', Production: 'Продюсирование',
  Writing: 'Сценарии', Camera: 'Операторская работа', Sound: 'Звук',
}

function formatPersonDate(value: string) {
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('ru-RU', {
    dateStyle: 'long',
    timeZone: 'UTC',
  })
}

function formatPersonBirth(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const birthday = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(birthday.getTime()) || birthday.toISOString().slice(0, 10) !== value) return value
  const today = new Date()
  const beforeBirthday = today.getMonth() < birthday.getUTCMonth() || (
    today.getMonth() === birthday.getUTCMonth() && today.getDate() < birthday.getUTCDate()
  )
  const age = today.getFullYear() - birthday.getUTCFullYear() - Number(beforeBirthday)
  const unit = new Intl.PluralRules('ru').select(age)
  return age < 0 ? formatPersonDate(value) : `${formatPersonDate(value)} · ${age} ${unit === 'one' ? 'год' : unit === 'few' ? 'года' : 'лет'}`
}

interface FilmographyPreview {
  work: PersonFilmographyItem
  anchor: HTMLElement
  manual: boolean
  documentary: boolean
}

interface ReferenceSelection extends ReferenceMovie {
  movie: MovieView
  note: string
}

function referenceKey({ mediaType, tmdbId }: Pick<ReferenceMovie, 'mediaType' | 'tmdbId'>) {
  return `${mediaType}:${tmdbId}`
}

const referencePageSize = 24
const genreStates = [
  { id: 'ignore', label: 'Не учитывать' },
  { id: 'prefer', label: 'Желательно' },
  { id: 'require', label: 'Обязательно' },
  { id: 'exclude', label: 'Исключить' },
] as const
type GenreState = typeof genreStates[number]['id']

const categoryNames = { movie: 'Художественные фильмы', tv: 'Сериалы', doc: 'Документальное кино' }
const regionNames = new Intl.DisplayNames('ru', { type: 'region', fallback: 'none' })
const languageNames = new Intl.DisplayNames('ru', { type: 'language', fallback: 'none' })
const initialConstraints: Omit<RecommendationConstraints, 'yearFrom' | 'yearTo'> & {
  yearFrom: string
  yearTo: string
} = {
  category: null, yearFrom: '', yearTo: '', country: null, originalLanguage: null,
  ageRating: null, minTmdbRating: null, allowPreviouslyWatched: false,
}

function constraintChoices(options: RecommendationConstraintOptions) {
  const sortByName = (left: { name: string }, right: { name: string }) => left.name.localeCompare(right.name, 'ru')
  const countryCode = /^[A-Z]{2}$/
  const languageCode = /^[a-z]{2}$/
  return {
    countries: Object.entries(options.countries)
      .filter(([id]) => countryCode.test(id))
      .map(([id, name]) => ({ id, name: regionNames.of(id) ?? name ?? id }))
      .sort(sortByName),
    languages: Object.entries(options.languages)
      .filter(([id]) => languageCode.test(id))
      .map(([id, name]) => ({ id, name: languageNames.of(id) ?? name ?? id }))
      .sort(sortByName),
    ageRatings: Object.entries(options.certifications)
      .filter(([country]) => countryCode.test(country))
      .flatMap(([country, ratings]) => ratings.map(rating => ({
        id: `${country}:${rating}`,
        name: `${regionNames.of(country) ?? options.countries[country] ?? country} · ${rating}`,
        country, rating,
      })))
      .sort(sortByName),
  }
}

function ConstraintMenu({ label, value, options, change }: {
  label: string
  value: string | null
  options: { id: string; name: string }[]
  change: (value: string | null) => void
}) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLocaleLowerCase('ru')
  const visible = options.filter(({ id, name }) => `${name} ${id}`.toLocaleLowerCase('ru').includes(query))
  return (
    <CatalogMenu label={label} active={value !== null} value={options.find(item => item.id === value)?.name}>
      {close => <>
        <input type="search" className="configurator-option-search" aria-label={`Поиск: ${label}`}
          placeholder="Поиск" value={search} onChange={event => setSearch(event.target.value)} />
        <button type="button" aria-pressed={value === null} onClick={() => {
          change(null)
          setSearch('')
          close()
        }}>Без ограничения</button>
        {visible.map(item => (
          <button type="button" key={item.id} aria-pressed={value === item.id} onClick={() => {
            change(item.id)
            setSearch('')
            close()
          }}>{item.name}</button>
        ))}
        {!visible.length && <small>Совпадений нет</small>}
      </>}
    </CatalogMenu>
  )
}

function ReferenceMovieInfo({ movie }: { movie: MovieView }) {
  return <>
    {movie.poster ? <img src={movie.poster} alt="" loading="lazy" />
      : <span className="configurator-poster-fallback">Нет постера</span>}
    <div className="configurator-reference-info">
      <strong>{movie.title}</strong>
      <small>
        {[movie.year, movie.mediaType === 'tv' ? 'Сериал' : null,
          movie.personalRating === null ? null : `Моя оценка: ${movie.personalRating}/5`]
          .filter(Boolean).join(' · ')}
      </small>
    </div>
  </>
}

const configuratorCards = [
  { id: 'wish', title: 'Пожелание', question: 'Что хотите посмотреть?' },
  {
    id: 'references',
    title: 'Ориентиры',
    question: 'На какие фильмы ориентироваться?',
  },
  { id: 'genres', title: 'Жанры', question: 'Какие жанры учитывать?' },
  {
    id: 'constraints',
    title: 'Ограничения',
    question: 'Есть ли дополнительные ограничения?',
  },
]

const configuratorProfiles = [
  {
    option: 'usePersonalPreferences',
    availability: 'personalPreferences',
    label: 'Учитывать мои кинематографические предпочтения',
    summaryLabel: 'Личные предпочтения',
    unavailable: 'В просмотренном пока нет личных оценок, тегов или отзывов.',
  },
  {
    option: 'useLibraryDnaProfile',
    availability: 'libraryDnaProfile',
    label: 'Учитывать DNA-профиль библиотеки',
    summaryLabel: 'DNA-профиль библиотеки',
    unavailable: 'В просмотренном пока нет доступных Movie DNA.',
  },
] as const

function CineLibraryHero() {
  return (
    <div className="cinelibrary-hero">
      <CineLibraryWordmark variant={getTypographyVariant(16)} />
      <p className="cinelibrary-tagline">Ваша личная история кино</p>
    </div>
  )
}

const EMPTY_CATALOG: MovieView[] = []

function App() {
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [connectionDialog, setConnectionDialog] = useState<'telegram' | 'api' | null>(null)
  const menuToggle = useRef<HTMLButtonElement>(null)
  const settingsSidebar = useRef<HTMLElement>(null)
  useEffect(() => {
    if (isMenuOpen) settingsSidebar.current?.querySelector('button')?.focus()
  }, [isMenuOpen])

  const [knownMovies, setKnownMovies] = useState<MovieView[]>([])
  const [catalogRevision, setCatalogRevision] = useState(0)
  const [loadedCatalogRevision, setLoadedCatalogRevision] = useState<number | null>(null)
  const [mediaCatalog, setMediaCatalog] = useState<{
    status: MediaSyncStatus
    revision: number
    movies: MovieView[] | null
  } | null>(null)
  const [changingWatchId, setChangingWatchId] = useState<number | null>(null)
  const [watchNotice, setWatchNotice] = useState<MovieView | null>(null)
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState(() => ({ ...initialFilters, availability: 'available' }))
  const [sort, setSort] = useState<CatalogSort>(savedSort)
  const mediaStatus = filters.availability === 'available' || filters.availability === 'downloading'
    ? filters.availability : null
  const currentMedia = mediaCatalog?.status === mediaStatus && mediaCatalog.revision === catalogRevision
    ? mediaCatalog : null
  const catalogMovies = mediaStatus ? currentMedia?.movies ?? EMPTY_CATALOG : knownMovies
  const knownGenres = useMemo(() => collectGenreOptions(catalogMovies.flatMap(movie => movie.genreDetails)), [catalogMovies])
  const [appliedCatalogGenres, setAppliedCatalogGenres] = useState(knownGenres)
  const catalogReady = mediaStatus ? currentMedia?.movies != null : loadedCatalogRevision === catalogRevision
  if (catalogReady && appliedCatalogGenres !== knownGenres) {
    setAppliedCatalogGenres(knownGenres)
    const genres = knownGenres.reconcileSelection(filters.genres)
    if (genres !== filters.genres) setFilters({ ...filters, genres })
  }
  const movies = useMemo(() => catalogMovies
    .filter(movie => matchesCatalog(movie, filters, search, knownGenres.keyFor))
    .sort((a, b) => compareMovies(a, b, sort)), [catalogMovies, filters, search, sort, knownGenres])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const catalogLoading = mediaStatus ? currentMedia === null : isLoading
  const catalogError = currentMedia?.movies === null ? 'Не удалось загрузить медиатеку.' : error
  const [selectedMovie, setSelectedMovie] = useState<MovieView | null>(null)
  const [selectedPerson, setSelectedPerson] = useState<MovieCredit | null>(null)
  const [personDetails, setPersonDetails] = useState<PersonRecord | null>(null)
  const [isPersonLoading, setIsPersonLoading] = useState(false)
  const [personError, setPersonError] = useState('')
  const [personLoadAttempt, setPersonLoadAttempt] = useState(0)
  const [biographyExpanded, setBiographyExpanded] = useState(false)
  const longBiography = (personDetails?.biography.length ?? 0) > 300
    || (personDetails?.biography.split('\n').length ?? 0) > 4
  const [tasteTags, setTasteTags] = useState<TasteTagDefinition[]>([])
  const [isMovieEditing, setIsMovieEditing] = useState(false)
  const [draftPersonalRating, setDraftPersonalRating] = useState<number | null>(null)
  const [draftTagCodes, setDraftTagCodes] = useState<string[]>([])
  const [draftComment, setDraftComment] = useState('')
  const [filmographyPreview, setFilmographyPreview] =
    useState<FilmographyPreview | null>(null)
  const [filmographyDetail, setFilmographyDetail] = useState<{
    work: PersonFilmographyItem
    detailsUnavailable: boolean
  } | null>(null)
  const personDialogRef = useRef<HTMLDivElement>(null)
  const filmographyCloseButtonRef = useRef<HTMLButtonElement>(null)
  const filmographyReturnRef = useRef<{ row: HTMLButtonElement; scrollTop: number } | null>(null)
  const personCloseButtonRef = useRef<HTMLButtonElement>(null)
  const personOpenerRef = useRef<{ trigger: HTMLElement; dialog: HTMLElement | null; scrollTop: number } | null>(null)
  const [requestingMovieId, setRequestingMovieId] = useState<number | null>(null)
  const requestInFlight = useRef(false)
  const [downloadResults, setDownloadResults] = useState<Partial<Record<number, DownloadFeedback>>>({})
  const [activeDownloadIds, setActiveDownloadIds] = useState<ReadonlySet<number>>(() => new Set())
  const [enlargedImage, setEnlargedImage] = useState<{
    src: string
    alt: string
  } | null>(null)
  const [isRecommendationOpen, setIsRecommendationOpen] = useState(false)
  const [isLibraryImportOpen, setIsLibraryImportOpen] = useState(false)
  const [libraryImportText, setLibraryImportText] = useState('')
  const [libraryImportJobId, setLibraryImportJobId] = useState<string | null>(null)
  const [libraryImportLogs, setLibraryImportLogs] = useState<LibraryImportLog[]>([])
  const [libraryImportItems, setLibraryImportItems] = useState<LibraryImportItem[]>([])
  const [selectedImportCandidateIds, setSelectedImportCandidateIds] = useState<Set<number>>(
    new Set(),
  )
  const [activeCandidateImportIds, setActiveCandidateImportIds] = useState<Set<number>>(
    new Set(),
  )
  const [libraryImportError, setLibraryImportError] = useState('')
  const [isLibraryImportRunning, setIsLibraryImportRunning] = useState(false)
  const [isStoppingLibraryImport, setIsStoppingLibraryImport] = useState(false)
  const libraryHeading = useRef<HTMLHeadingElement>(null)
  const [configuratorStep, setConfiguratorStep] = useState(0)
  const [visitedConfiguratorSteps, setVisitedConfiguratorSteps] = useState([0])
  const [configuratorWish, setConfiguratorWish] = useState('')
  const [profileAvailability, setProfileAvailability] =
    useState<RecommendationProfileAvailability | null>(null)
  const [profileAvailabilityFailed, setProfileAvailabilityFailed] = useState(false)
  const [profileChoices, setProfileChoices] = useState<Partial<RecommendationProfileOptions>>({})
  const profilesLoading = profileAvailability === null && !profileAvailabilityFailed
  const profileOptions: RecommendationProfileOptions = {
    usePersonalPreferences: Boolean(profileAvailability?.personalPreferences)
      && (profileChoices.usePersonalPreferences ?? true),
    useLibraryDnaProfile: Boolean(profileAvailability?.libraryDnaProfile)
      && (profileChoices.useLibraryDnaProfile ?? true),
  }
  const profileStatus = (profile: typeof configuratorProfiles[number]) => {
    if (profilesLoading) return 'проверяем доступность'
    if (profileAvailabilityFailed) return 'доступность не проверена'
    if (!profileAvailability?.[profile.availability]) return 'данных пока нет'
    return profileOptions[profile.option] ? 'учитывается' : 'выключено'
  }
  const [referenceSelections, setReferenceSelections] = useState<ReferenceSelection[]>([])
  const [genreSelections, setGenreSelections] = useState<Partial<Record<number, GenreState>>>({})
  const [genreDictionary, setGenreDictionary] = useState<TmdbGenreDictionary | null>(null)
  const [genreLoadError, setGenreLoadError] = useState('')
  const [genreLoadAttempt, setGenreLoadAttempt] = useState(0)
  const [configuratorSearch, setConfiguratorSearch] = useState('')
  const [referenceFilters, setReferenceFilters] = useState(initialFilters)
  const [referenceSort, setReferenceSort] = useState<CatalogSort>('rating_desc')
  const [referenceVisibleCount, setReferenceVisibleCount] = useState(referencePageSize)
  const [configuratorConstraints, setConfiguratorConstraints] = useState(initialConstraints)
  const [constraintOptions, setConstraintOptions] = useState<RecommendationConstraintOptions | null>(null)
  const constraintPickers = useMemo(() => constraintOptions ? constraintChoices(constraintOptions) : null, [constraintOptions])
  const [constraintLoadError, setConstraintLoadError] = useState('')
  const [constraintLoadAttempt, setConstraintLoadAttempt] = useState(0)
  const [isConfiguratorSummary, setIsConfiguratorSummary] = useState(false)
  const [isEditingConfiguratorStep, setIsEditingConfiguratorStep] =
    useState(false)
  const recommendationOpener = useRef<HTMLButtonElement>(null)
  const recommendationHeading = useRef<HTMLHeadingElement>(null)
  const configuratorHeading = useRef<HTMLHeadingElement>(null)
  const configuratorContent = useRef<HTMLDivElement>(null)
  const [recommendationCount, setRecommendationCount] = useState(5)
  const [submittedRecommendation, setSubmittedRecommendation] = useState<RecommendationRequest | null>(null)
  const recommendationSubmitting = useRef(false)
  const recommendationAttempt = useRef<{ key: string; snapshot: string } | null>(null)
  const [recommendationResult, setRecommendationResult] =
    useState<RecommendationResponse | null>(null)
  const [isRecommending, setIsRecommending] = useState(false)
  const [recommendationJobId, setRecommendationJobId] = useState<string | null>(null)
  const [recommendationLogs, setRecommendationLogs] =
    useState<RecommendationJobLog[]>([])
  const [isStoppingRecommendation, setIsStoppingRecommendation] = useState(false)
  const [recommendationError, setRecommendationError] = useState('')
  const closeRecommendation = useCallback(() => {
    setIsRecommendationOpen(false)
    recommendationOpener.current?.focus({ preventScroll: true })
  }, [])
  const movieCloseButtonRef = useRef<HTMLButtonElement>(null)
  const movieTriggerRef = useRef<HTMLElement | null>(null)
  const previewTimerRef = useRef<number | null>(null)
  const previewOpenerRef = useRef<HTMLButtonElement | null>(null)
  const selectedMovieId = selectedMovie?.id
  const selectedMovieTmdbId = selectedMovie?.tmdbId ?? null

  const showMediaStatus = (availability: MediaSyncStatus | '') => {
    setWatchNotice(null)
    setSearch('')
    setFilters({ ...initialFilters, availability })
    setIsMenuOpen(false)
    requestAnimationFrame(() => libraryHeading.current?.focus())
  }

  const closeMovie = () => {
    setSelectedPerson(null)
    setSelectedMovie(null)
    setIsMovieEditing(false)
    setDraftPersonalRating(null)
    setDraftTagCodes([])
    setDraftComment('')
  }

  const openMovie = (movie: MovieView) => {
    movieTriggerRef.current = document.activeElement as HTMLElement | null
    setIsMovieEditing(false)
    setSelectedMovie(movie)
  }

  const closePerson = () => {
    closeFilmographyPreview(false)
    setSelectedPerson(null)
    setPersonDetails(null)
    setIsPersonLoading(false)
    setPersonError('')
  }

  const openPerson = (person: MovieCredit) => {
    const trigger = document.activeElement
    if (trigger instanceof HTMLElement) {
      const dialog = trigger.closest<HTMLElement>('[role="dialog"]')
      personOpenerRef.current = { trigger, dialog, scrollTop: dialog?.scrollTop ?? 0 }
    }
    setBiographyExpanded(false)
    closeFilmographyPreview(false)
    setPersonDetails(null)
    setIsPersonLoading(person.personId !== null)
    setPersonError(
      person.personId === null
        ? 'Карточка пока не связана с базой людей.'
        : '',
    )
    setSelectedPerson(person)
  }

  const retryPerson = () => {
    setPersonError('')
    setIsPersonLoading(true)
    setPersonLoadAttempt(attempt => attempt + 1)
  }

  const openFilmographyDetail = (row: HTMLButtonElement, work: PersonFilmographyItem) => {
    closeFilmographyPreview(false)
    filmographyReturnRef.current = {
      row,
      scrollTop: personDialogRef.current?.scrollTop ?? 0,
    }
    setFilmographyDetail({ work, detailsUnavailable: false })
  }

  const clearPreviewTimer = useCallback(() => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current)
      previewTimerRef.current = null
    }
  }, [])

  const closeFilmographyPreview = useCallback((restoreFocus: boolean) => {
    clearPreviewTimer()
    setFilmographyPreview(null)
    if (restoreFocus) previewOpenerRef.current?.focus({ preventScroll: true })
    previewOpenerRef.current = null
  }, [clearPreviewTimer])

  useEffect(() => clearPreviewTimer, [clearPreviewTimer])

  const hoverFilmographyItem = (anchor: HTMLElement, work: PersonFilmographyItem) => {
    if (filmographyPreview?.manual) return
    clearPreviewTimer()
    if (filmographyPreview?.anchor === anchor) return
    previewTimerRef.current = window.setTimeout(() => {
      if (anchor.isConnected) setFilmographyPreview({ anchor, work, manual: false, documentary: work.documentary })
    }, 550)
  }

  const scheduleFilmographyPreviewClose = () => {
    if (filmographyPreview?.manual) return
    clearPreviewTimer()
    previewTimerRef.current = window.setTimeout(() => closeFilmographyPreview(false), 250)
  }

  const openFilmographyPreview = (
    anchor: HTMLElement,
    opener: HTMLButtonElement,
    work: PersonFilmographyItem,
  ) => {
    clearPreviewTimer()
    if (filmographyPreview?.manual && filmographyPreview.anchor === anchor) {
      closeFilmographyPreview(true)
      return
    }
    previewOpenerRef.current = opener
    setFilmographyPreview({ anchor, work, manual: true, documentary: work.documentary })
  }

  const previewWorkId = filmographyPreview?.work.tmdbMovieId
  const previewMediaType = filmographyPreview?.work.mediaType
  const previewNeedsDetails = filmographyPreview !== null && (
    !filmographyPreview.work.overview || filmographyPreview.work.genres.length === 0
  )

  const filmographyDetailOpen = filmographyDetail !== null
  const personOpen = selectedPerson !== null
  const detailMediaType = filmographyDetail?.work.mediaType
  const detailWorkId = filmographyDetail?.work.tmdbMovieId
  const detailNeedsData = filmographyDetail !== null && (
    !filmographyDetail.work.overview || filmographyDetail.work.genres.length === 0
  )

  useLayoutEffect(() => {
    if (personOpen) {
      personCloseButtonRef.current?.focus()
      return
    }
    const opener = personOpenerRef.current
    if (opener) {
      if (opener.dialog) opener.dialog.scrollTop = opener.scrollTop
      opener.trigger.focus({ preventScroll: true })
      personOpenerRef.current = null
    }
  }, [personOpen])

  useLayoutEffect(() => {
    if (filmographyDetailOpen) {
      filmographyCloseButtonRef.current?.focus()
      return
    }
    const previous = filmographyReturnRef.current
    if (previous && personDialogRef.current) {
      personDialogRef.current.scrollTop = previous.scrollTop
      previous.row.focus({ preventScroll: true })
    }
    filmographyReturnRef.current = null
  }, [filmographyDetailOpen])

  useEffect(() => {
    if (!detailMediaType || detailWorkId === undefined || !detailNeedsData) return
    const controller = new AbortController()
    loadFilmographyWork(detailMediaType, detailWorkId, controller.signal)
      .then((work) => {
        if (controller.signal.aborted) return
        setFilmographyDetail((current) => {
          if (current?.work.tmdbMovieId !== work.tmdbMovieId || current.work.mediaType !== work.mediaType) {
            return current
          }
          const row = current.work
          return {
            work: {
              ...row,
              overview: row.overview || work.overview,
              genres: row.genres.length > 0 ? row.genres : work.genres,
              posterUrl: row.posterUrl ?? work.posterUrl,
              voteAverage: row.voteAverage ?? work.voteAverage,
              releaseYear: row.releaseYear ?? work.releaseYear,
            },
            detailsUnavailable: false,
          }
        })
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setFilmographyDetail((current) => current && { ...current, detailsUnavailable: true })
        }
      })
    return () => controller.abort()
  }, [detailMediaType, detailNeedsData, detailWorkId])

  useEffect(() => {
    if (previewWorkId === undefined || !previewMediaType || !previewNeedsDetails) return
    const controller = new AbortController()
    loadFilmographyWork(previewMediaType, previewWorkId, controller.signal)
      .then((work) => {
        if (controller.signal.aborted) return
        setFilmographyPreview((preview) => {
          if (preview?.work.tmdbMovieId !== work.tmdbMovieId || preview.work.mediaType !== work.mediaType) return preview
          const row = preview.work
          return {
            ...preview,
            work: {
              ...row,
              genres: row.genres.length ? row.genres : work.genres,
              overview: row.overview || work.overview,
              posterUrl: row.posterUrl ?? work.posterUrl,
              voteAverage: row.voteAverage ?? work.voteAverage,
              releaseYear: row.releaseYear ?? work.releaseYear,
            },
          }
        })
      })
      .catch(() => {
        // Keep the information already provided by the list.
      })
    return () => controller.abort()
  }, [previewMediaType, previewNeedsDetails, previewWorkId])

  useEffect(() => {
    const controller = new AbortController()
    setIsLoading(true)
    setError('')
    loadMovies('', 'all', { genre: '', sort: 'title_asc' }, controller.signal)
      .then(items => {
        if (controller.signal.aborted) return
        setKnownMovies(items)
        setLoadedCatalogRevision(catalogRevision)
      })
      .catch(() => { if (!controller.signal.aborted) setError('Не удалось загрузить библиотеку.') })
      .finally(() => { if (!controller.signal.aborted) setIsLoading(false) })
    return () => controller.abort()
  }, [catalogRevision])

  useEffect(() => {
    const controller = new AbortController()
    loadDownloadRequests(controller.signal)
      .then((requests) => {
        if (!controller.signal.aborted) {
          const active = requests.filter((request) => request.status === 'requested')
          setActiveDownloadIds((current) => new Set([...current, ...active.map((request) => request.tmdbMovieId)]))
        }
      })
      .catch(() => {
        // The write endpoint also checks active requests when the list is unavailable.
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!mediaStatus) return
    const controller = new AbortController()
    const save = (movies: MovieView[] | null) => {
      if (!controller.signal.aborted) setMediaCatalog({ status: mediaStatus, revision: catalogRevision, movies })
    }
    loadMovies('', 'all', { genre: '', sort: 'title_asc', availability: mediaStatus, personalLibrary: false }, controller.signal)
      .then(save)
      .catch(() => save(null))
    return () => controller.abort()
  }, [mediaStatus, catalogRevision])

  useEffect(() => {
    const controller = new AbortController()
    loadTasteTags(controller.signal)
      .then(setTasteTags)
      .catch((requestError: unknown) => {
        if (requestError instanceof DOMException && requestError.name === 'AbortError') {
          return
        }
        setError('Не удалось загрузить теги впечатлений.')
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!isRecommendationOpen) return
    const controller = new AbortController()
    loadRecommendationProfileAvailability(controller.signal)
      .then((availability) => {
        if (!controller.signal.aborted) setProfileAvailability(availability)
      })
      .catch(() => {
        if (!controller.signal.aborted) setProfileAvailabilityFailed(true)
      })
    return () => controller.abort()
  }, [isRecommendationOpen])

  useLayoutEffect(() => {
    if (!isRecommendationOpen) return
    if (configuratorContent.current) configuratorContent.current.scrollTop = 0
    const heading = configuratorHeading.current ?? recommendationHeading.current
    heading?.focus({ preventScroll: true })
  }, [isRecommendationOpen, configuratorStep, isConfiguratorSummary, recommendationResult])

  useEffect(() => {
    if (!isRecommendationOpen || isConfiguratorSummary || configuratorStep !== 2 || genreDictionary) return
    const controller = new AbortController()
    loadTmdbGenres(controller.signal)
      .then((dictionary) => {
        if (!controller.signal.aborted) {
          setGenreDictionary(dictionary)
          setGenreLoadError('')
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setGenreLoadError(error instanceof Error ? error.message : 'Не удалось загрузить справочник жанров TMDB')
        }
      })
    return () => controller.abort()
  }, [isRecommendationOpen, isConfiguratorSummary, configuratorStep, genreDictionary, genreLoadAttempt])

  useEffect(() => {
    if (!isRecommendationOpen || isConfiguratorSummary || configuratorStep !== 3 || constraintOptions) return
    const controller = new AbortController()
    loadRecommendationConstraintOptions(controller.signal)
      .then(options => {
        if (!controller.signal.aborted) {
          setConstraintOptions(options)
          setConstraintLoadError('')
        }
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setConstraintLoadError(error instanceof Error ? error.message : 'Не удалось загрузить справочники TMDB')
        }
      })
    return () => controller.abort()
  }, [isRecommendationOpen, isConfiguratorSummary, configuratorStep, constraintOptions, constraintLoadAttempt])

  useEffect(() => {
    if (!recommendationJobId) return
    const controller = new AbortController()
    let timer: number | undefined

    const poll = async () => {
      try {
        const job = await loadRecommendationJob(recommendationJobId, controller.signal)
        if (controller.signal.aborted) return
        setRecommendationLogs(job.logs)
        setRecommendationError('')
        if (job.status === 'completed' && job.result) {
          setRecommendationResult(job.result)
        } else if (job.status === 'failed' || job.status === 'completed') {
          setRecommendationError(job.error || 'Подбор завершился без результата')
        } else if (job.status === 'cancelled') {
          setRecommendationError('Подбор остановлен пользователем.')
        } else {
          timer = window.setTimeout(() => void poll(), 1000)
          return
        }
      } catch (requestError) {
        if (controller.signal.aborted) return
        if (!(requestError instanceof RecommendationApiError) || requestError.status !== 404) {
          setRecommendationError('Не удалось получить состояние подбора. Повторяем проверку.')
          timer = window.setTimeout(() => void poll(), 2000)
          return
        }
        setRecommendationError('Задача подбора больше недоступна. Можно запустить подбор заново.')
      }
      recommendationAttempt.current = null
      setIsRecommending(false)
      setIsStoppingRecommendation(false)
      setRecommendationJobId(null)
    }

    void poll()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [recommendationJobId])

  useEffect(() => {
    if (!libraryImportJobId) return
    let isActive = true

    const poll = async () => {
      try {
        const job = await loadLibraryImport(libraryImportJobId)
        if (!isActive) return
        setLibraryImportLogs(job.logs)
        if (job.status === 'completed') {
          setLibraryImportItems((currentItems) => [
            ...currentItems.filter((item) => !item.candidates.some(
              (candidate) => activeCandidateImportIds.has(candidate.tmdbId),
            )),
            ...(job.result?.items ?? []),
          ])
          setActiveCandidateImportIds(new Set())
          setIsLibraryImportRunning(false)
          setLibraryImportJobId(null)
          setCatalogRevision((revision) => revision + 1)
          return
        }
        if (job.status === 'failed' || job.status === 'cancelled') {
          setLibraryImportError(
            job.error || (job.status === 'cancelled' ? 'Добавление остановлено.' : 'Не удалось добавить фильмы.'),
          )
          setIsLibraryImportRunning(false)
          setIsStoppingLibraryImport(false)
          setLibraryImportJobId(null)
          setCatalogRevision((revision) => revision + 1)
          return
        }
        window.setTimeout(poll, 1000)
      } catch (requestError) {
        if (!isActive) return
        setLibraryImportError(
          requestError instanceof Error ? requestError.message : 'Не удалось получить состояние импорта',
        )
        setIsLibraryImportRunning(false)
        setLibraryImportJobId(null)
      }
    }
    void poll()
    return () => { isActive = false }
  }, [libraryImportJobId, activeCandidateImportIds])

  useEffect(() => {
    document.body.style.overflow = selectedMovie || isRecommendationOpen || isLibraryImportOpen
      ? 'hidden'
      : ''

    return () => {
      document.body.style.overflow = ''
    }
  }, [selectedMovie, isRecommendationOpen, isLibraryImportOpen])

  useEffect(() => {
    if (selectedMovieId === undefined) return

    movieCloseButtonRef.current?.focus()

    return () => {
      movieTriggerRef.current?.focus()
      movieTriggerRef.current = null
    }
  }, [selectedMovieId])

  useEffect(() => {
    if (!selectedPerson) return
    if (selectedPerson.personId === null) return

    const controller = new AbortController()
    loadPerson(selectedPerson.personId, controller.signal)
      .then((person) => {
        if (controller.signal.aborted) return
        setPersonDetails((current) => person.filmographyUnavailable && current?.id === person.id
          && !current.filmographyUnavailable ? current : person)
        setPersonError(person.filmographyUnavailable ? 'Не удалось обновить фильмографию.' : '')
      })
      .catch(() => {
        if (!controller.signal.aborted) setPersonError('Не удалось загрузить карточку человека.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsPersonLoading(false)
      })

    return () => controller.abort()
  }, [selectedPerson, personLoadAttempt, catalogRevision])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isMenuOpen) {
          setIsMenuOpen(false)
          menuToggle.current?.focus()
        } else if (enlargedImage) {
          setEnlargedImage(null)
        } else if (filmographyDetailOpen) {
          setFilmographyDetail(null)
        } else if (selectedPerson) {
          closePerson()
        } else if (isMovieEditing) {
          setIsMovieEditing(false)
          setDraftPersonalRating(null)
          setDraftTagCodes([])
          setDraftComment('')
        } else if (selectedMovie) {
          closeMovie()
        } else if (isRecommendationOpen) {
          closeRecommendation()
        } else if (isLibraryImportOpen) {
          setIsLibraryImportOpen(false)
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)

    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [
    selectedMovie,
    selectedPerson,
    isMovieEditing,
    enlargedImage,
    filmographyDetailOpen,
    isRecommendationOpen,
    closeRecommendation,
    isLibraryImportOpen,
    isMenuOpen,
  ])


  const getDownloadState = (tmdbId: number | null, availability: AvailabilityStatus | null) => ({
    requestDownload: tmdbId === null || availability === 'available' ? 'hidden' : requestingMovieId === null ? 'enabled' : 'disabled',
    downloadPending: tmdbId !== null && requestingMovieId === tmdbId,
    downloadResult: tmdbId === null ? undefined : downloadResults[tmdbId],
    downloadRequested: tmdbId !== null && hasBlockingDownloadRequest(activeDownloadIds, tmdbId, availability),
  } as const)
  const getFilmographyDownloadState = (work: PersonFilmographyItem) => getDownloadState(
    work.mediaType === 'movie' ? work.tmdbMovieId : null,
    work.availability,
  )
  const watchedLibrary = useMemo(() => knownMovies.filter(movie => movie.inLibrary && movie.watched), [knownMovies])
  const referenceGenres = useMemo(() => collectGenreOptions(watchedLibrary.flatMap(movie => movie.genreDetails)), [watchedLibrary])
  const [appliedReferenceGenres, setAppliedReferenceGenres] = useState(referenceGenres)
  if (loadedCatalogRevision === catalogRevision && appliedReferenceGenres !== referenceGenres) {
    setAppliedReferenceGenres(referenceGenres)
    const genres = referenceGenres.reconcileSelection(referenceFilters.genres)
    if (genres !== referenceFilters.genres) setReferenceFilters({ ...referenceFilters, genres })
  }
  const referenceResults = useMemo(() => watchedLibrary
    .filter(movie => matchesCatalog(movie, referenceFilters, configuratorSearch, referenceGenres.keyFor))
    .sort((left, right) => compareMovies(left, right, referenceSort)),
  [watchedLibrary, referenceFilters, configuratorSearch, referenceSort, referenceGenres])
  const recommendationGenres = useMemo(() => {
    const byId = new Map<number, { id: number; name: string; types: ('movie' | 'tv')[] }>()
    for (const type of ['movie', 'tv'] as const) {
      for (const genre of genreDictionary?.[type] ?? []) {
        const existing = byId.get(genre.id)
        if (existing) existing.types.push(type)
        else byId.set(genre.id, { ...genre, types: [type] })
      }
    }
    return [...byId.values()].sort((left, right) => compareCatalogNames(left.name, right.name) || left.id - right.id)
  }, [genreDictionary])
  const countryName = (code: string) => regionNames.of(code) ?? constraintOptions?.countries[code] ?? code
  const languageName = (code: string) => languageNames.of(code) ?? constraintOptions?.languages[code] ?? code
  const constraints: RecommendationConstraints = {
    ...configuratorConstraints,
    yearFrom: configuratorConstraints.yearFrom ? Number(configuratorConstraints.yearFrom) : null,
    yearTo: configuratorConstraints.yearTo ? Number(configuratorConstraints.yearTo) : null,
  }
  const { yearFrom, yearTo, category, country, originalLanguage, ageRating, minTmdbRating, allowPreviouslyWatched } = constraints
  const visibleRecommendationGenres = useMemo(() => {
    if (!category) return recommendationGenres
    if (category !== 'doc') {
      return recommendationGenres.filter(genre => genre.types.includes(category) && (category !== 'movie' || genre.id !== 99))
    }
    const documentaryFilter = { ...initialFilters, category }
    const documentaryGenres = new Set(knownMovies
      .filter(movie => matchesCatalog(movie, documentaryFilter, ''))
      .flatMap(movie => movie.genres.map(name => `${movie.mediaType}:${name.trim().toLocaleLowerCase('ru')}`)))
    return recommendationGenres.filter(genre =>
      genre.id === 99 || genre.types.some(type => documentaryGenres.has(`${type}:${genre.name.trim().toLocaleLowerCase('ru')}`)))
  }, [category, knownMovies, recommendationGenres])
  const activeGenres = visibleRecommendationGenres.flatMap(genre => {
    const state = genreStates.find(item => item.id === genreSelections[genre.id])
    return state && state.id !== 'ignore' ? [{ ...genre, state }] : []
  })
  const hiddenGenreCount = Object.keys(genreSelections).length - activeGenres.length
  const requiredGenres = activeGenres.filter(genre => genre.state.id === 'require')
  const eligibleTypes = (['movie', 'tv'] as const).filter(type =>
    (category !== 'movie' && category !== 'tv' || type === category)
    && requiredGenres.every(genre => genre.types.includes(type)))
  const genreConflict = !eligibleTypes.length
    || (category === 'doc' && genreSelections[99] === 'exclude')
    ? 'Жанры несовместимы с выбранной категорией или друг с другом.' : ''
  const supportedAgeRating = (ratingCountry: string, rating: string) =>
    !constraintOptions?.certificationsByType || eligibleTypes.some(type =>
      constraintOptions.certificationsByType?.[type][ratingCountry]?.includes(rating))
  const visibleAgeRatings = constraintPickers?.ageRatings.filter(option =>
    supportedAgeRating(option.country, option.rating) || (option.country === ageRating?.country && option.rating === ageRating.rating))
  const constraintValues = [
    category && categoryNames[category],
    yearFrom !== null && `Год выпуска от: ${yearFrom}`,
    yearTo !== null && `Год выпуска до: ${yearTo}`,
    country && `Страна производства: ${countryName(country)}`,
    originalLanguage && `Оригинальный язык: ${languageName(originalLanguage)}`,
    ageRating && `Возрастной рейтинг: ${countryName(ageRating.country)} · ${ageRating.rating}`,
    minTmdbRating !== null && `Рейтинг TMDB от: ${minTmdbRating.toLocaleString('ru-RU')}`,
  ].filter((value): value is string => typeof value === 'string')
  const hasCriteria = Boolean(configuratorWish.trim() || referenceSelections.length || activeGenres.length
    || constraintValues.length || profileOptions.usePersonalPreferences || profileOptions.useLibraryDnaProfile)
  const yearError = [yearFrom, yearTo].some(year => year !== null && (!Number.isInteger(year) || year < 1888 || year > 2200))
    ? 'Укажите целый год от 1888 до 2200.'
    : yearFrom !== null && yearTo !== null && yearFrom > yearTo
      ? 'Начальный год должен быть раньше конечного или совпадать с ним.'
      : ''
  const constraintError = yearError || (!genreConflict && ageRating && !supportedAgeRating(ageRating.country, ageRating.rating)
    ? 'Возрастной рейтинг несовместим с выбранной категорией или жанрами.' : '')
  const canSubmitRecommendation = !profilesLoading && !genreConflict && !constraintError && hasCriteria

  const changeRecommendationCategory = (value: string) => {
    setConfiguratorConstraints(current => ({
      ...current, category: value === 'movie' || value === 'doc' || value === 'tv' ? value : null,
    }))
  }

  const changeReference = (id: string, values: Partial<Pick<ReferenceSelection, 'relation' | 'note'>>) => {
    setReferenceSelections(current => current.map(item => referenceKey(item) === id ? { ...item, ...values } : item))
  }

  const getConfiguratorValues = (step: number): string[] => {
    if (step === 0) return configuratorWish.trim() ? [configuratorWish.trim()] : []
    if (step === 1) {
      return referenceSelections.map(({ movie, relation, note }) => [
        `${relation === 'similar' ? 'Похожее на' : 'Не похожее на'}: ${movie.title} (${movie.year})`,
        note.trim(),
      ].filter(Boolean).join(' — '))
    }
    if (step === 2) {
      return activeGenres.map(({ name, state }) => `${state.label}: ${name}`)
    }
    return constraintValues
  }

  const clearConfiguratorCard = (step: number) => {
    if (step === 0) setConfiguratorWish('')
    if (step === 1) setReferenceSelections([])
    if (step === 2) setGenreSelections({})
    if (step === 3) setConfiguratorConstraints(initialConstraints)
  }

  const goToConfiguratorStep = (step: number, editing = false) => {
    setConfiguratorStep(step)
    setVisitedConfiguratorSteps((visited) => visited.includes(step) ? visited : [...visited, step])
    setIsEditingConfiguratorStep(editing)
    setIsConfiguratorSummary(false)
  }

  const showConfiguratorSummary = () => {
    setIsEditingConfiguratorStep(false)
    setIsConfiguratorSummary(true)
  }

  const finishConfiguratorCard = () => {
    if (isEditingConfiguratorStep || configuratorStep === configuratorCards.length - 1) {
      showConfiguratorSummary()
    } else {
      goToConfiguratorStep(configuratorStep + 1)
    }
  }

  const submitRecommendationRequest = async () => {
    if (isRecommending || recommendationSubmitting.current || !canSubmitRecommendation) return
    recommendationSubmitting.current = true
    setIsRecommending(true)
    setIsStoppingRecommendation(false)
    setRecommendationError('')
    setRecommendationLogs([])
    try {
      const references = referenceSelections.map(({ mediaType, tmdbId, relation, note }) => ({
        mediaType, tmdbId, relation, note: note.trim() || undefined,
      }))
      const genres = { required: [] as number[], preferred: [] as number[], excluded: [] as number[] }
      for (const { id, state } of activeGenres) {
        if (state.id === 'require') genres.required.push(id)
        if (state.id === 'prefer') genres.preferred.push(id)
        if (state.id === 'exclude') genres.excluded.push(id)
      }
      const snapshot: RecommendationRequest = {
        wish: configuratorWish.trim(), ...profileOptions,
        references, genres, constraints, limit: recommendationCount,
      }
      const serialized = JSON.stringify(snapshot)
      if (recommendationAttempt.current?.snapshot !== serialized) {
        recommendationAttempt.current = { key: generateUUID(), snapshot: serialized }
      }
      const job = await startRecommendationJob(snapshot, recommendationAttempt.current.key)
      setSubmittedRecommendation(snapshot)
      setRecommendationJobId(job.jobId)
      setRecommendationLogs(job.logs)
    } catch (requestError) {
      setRecommendationError(
        requestError instanceof Error
          ? requestError.message
          : 'Не удалось подобрать фильмы',
      )
      setIsRecommending(false)
    } finally {
      recommendationSubmitting.current = false
    }
  }

  const submitLibraryImport = async () => {
    if (!libraryImportText.trim() || isLibraryImportRunning) return
    setLibraryImportError('')
    setLibraryImportItems([])
    setSelectedImportCandidateIds(new Set())
    setLibraryImportLogs([])
    setIsLibraryImportRunning(true)
    setIsStoppingLibraryImport(false)
    try {
      const job = await startLibraryImport(libraryImportText.trim())
      setLibraryImportJobId(job.jobId)
      setLibraryImportLogs(job.logs)
    } catch (requestError) {
      setLibraryImportError(
        requestError instanceof Error ? requestError.message : 'Не удалось запустить добавление фильмов',
      )
      setIsLibraryImportRunning(false)
    }
  }

  const submitSelectedImportCandidates = async (ids = [...selectedImportCandidateIds]) => {
    if (ids.length === 0 || isLibraryImportRunning) return
    setLibraryImportError('')
    setIsLibraryImportRunning(true)
    setIsStoppingLibraryImport(false)
    try {
      const job = await startCandidateLibraryImport(ids)
      setActiveCandidateImportIds(new Set(ids))
      setLibraryImportJobId(job.jobId)
      setLibraryImportLogs(job.logs)
      setSelectedImportCandidateIds(new Set())
    } catch (requestError) {
      setLibraryImportError(
        requestError instanceof Error ? requestError.message : 'Не удалось добавить выбранные фильмы',
      )
      setIsLibraryImportRunning(false)
    }
  }

  const stopLibraryImport = async () => {
    if (!libraryImportJobId || isStoppingLibraryImport) return
    setIsStoppingLibraryImport(true)
    try {
      const job = await cancelLibraryImport(libraryImportJobId)
      setLibraryImportLogs(job.logs)
    } catch (requestError) {
      setLibraryImportError(
        requestError instanceof Error ? requestError.message : 'Не удалось остановить добавление',
      )
      setIsStoppingLibraryImport(false)
    }
  }

  const stopRecommendationRequest = async () => {
    if (!recommendationJobId || isStoppingRecommendation) return
    setIsStoppingRecommendation(true)
    try {
      const job = await cancelRecommendationJob(recommendationJobId)
      setRecommendationLogs(job.logs)
    } catch (requestError) {
      setRecommendationError(
        requestError instanceof Error
          ? requestError.message
          : 'Не удалось остановить подбор',
      )
      setIsStoppingRecommendation(false)
    }
  }

  const applyUserData = async (
    movie: MovieView,
    changes: MovieUserDataUpdate,
  ) => {
    try {
      const updatedMovie = await saveUserData(movie.id, changes)
      setSelectedMovie(current => current?.id === updatedMovie.id ? updatedMovie : current)
      setKnownMovies((currentMovies) => {
        const exists = currentMovies.some((item) => item.id === updatedMovie.id)
        return exists
          ? currentMovies.map((item) =>
              item.id === updatedMovie.id ? updatedMovie : item,
            )
          : [...currentMovies, updatedMovie]
      })
      setMediaCatalog(current => current?.movies ? {
        ...current,
        movies: current.movies.map(item => item.id === updatedMovie.id ? updatedMovie : item),
      } : current)
      if (updatedMovie.inLibrary !== movie.inLibrary) {
        setCatalogRevision(revision => revision + 1)
      }
      setError('')
      return updatedMovie
    } catch {
      setError(changes.watched === undefined
        ? 'Не удалось сохранить личные отметки.'
        : 'Не удалось изменить статус просмотра.')
      return false
    }
  }

  const startMovieEditing = () => {
    if (!selectedMovie) return
    setDraftPersonalRating(selectedMovie.personalRating)
    setDraftTagCodes(selectedMovie.feedbackTagCodes)
    setDraftComment(selectedMovie.comment)
    setIsMovieEditing(true)
  }

  const cancelMovieEditing = () => {
    setIsMovieEditing(false)
    setDraftPersonalRating(null)
    setDraftTagCodes([])
    setDraftComment('')
  }

  const saveMovieEditing = async () => {
    if (!selectedMovie) return
    const saved = await applyUserData(selectedMovie, {
      personalRating: draftPersonalRating,
      tagCodes: draftTagCodes,
      comment: draftComment.trim(),
    })
    if (saved) cancelMovieEditing()
  }

  const rememberActiveDownloads = (ids: number[]) => {
    setActiveDownloadIds((current) => new Set([...current, ...ids]))
  }

  const submitDownloadRequest = async (
    tmdbMovieId: number, review?: { attempt: DownloadReviewItem; decision: DownloadReviewDecision },
  ) => {
    if (requestInFlight.current) return
    requestInFlight.current = true
    setRequestingMovieId(tmdbMovieId)
    if (!review) setDownloadResults((current) => ({ ...current, [tmdbMovieId]: undefined }))
    try {
      const confirmed = review
        ? [await reviewDownload(review.attempt, review.decision)]
        : await requestMoviesByTmdb([tmdbMovieId])
      rememberActiveDownloads(confirmed.map(({ downloadRequest }) => downloadRequest.tmdbMovieId))
      setDownloadResults((current) => ({
        ...current, [tmdbMovieId]: { error: null, confirmedManually: review?.decision === 'found' },
      }))
    } catch (error) {
      const feedback: DownloadFeedback = {
        error: error instanceof DownloadDeliveryError
          ? error.message
          : 'Не удалось отправить запрос на загрузку. Попробуйте ещё раз.',
        review: error instanceof DownloadDeliveryError
          ? error.reviewRequired.find((attempt) => attempt.tmdbMovieId === tmdbMovieId)
          : undefined,
      }
      setDownloadResults((current) => ({ ...current, [tmdbMovieId]: feedback }))
    } finally {
      requestInFlight.current = false
      setRequestingMovieId(null)
    }
  }

  const submitDownloadReview = (attempt: DownloadReviewItem, decision: DownloadReviewDecision) => {
    void submitDownloadRequest(attempt.tmdbMovieId, { attempt, decision })
  }

  const toggleTasteTag = (tag: TasteTagDefinition) => {
    setDraftTagCodes((currentCodes) => {
      if (currentCodes.includes(tag.code)) {
        return currentCodes.filter((code) => code !== tag.code)
      }
      let nextCodes = [...currentCodes]
      if (tag.category === 'outcome') {
        nextCodes = nextCodes.filter((code) => !code.startsWith('outcome:'))
      }
      if (tag.category === 'strength' || tag.category === 'weakness') {
        const aspect = tag.code.split(':')[1]
        const opposite = tag.category === 'strength' ? 'weakness' : 'strength'
        nextCodes = nextCodes.filter((code) => code !== `${opposite}:${aspect}`)
      }
      return [...nextCodes, tag.code]
    })
  }

  function openConnectionDialog(kind: 'telegram' | 'api') {
    setIsMenuOpen(false)
    setConnectionDialog(kind)
  }

  function closeConnectionDialog() {
    setConnectionDialog(null)
    requestAnimationFrame(() => menuToggle.current?.focus())
  }

  return (
    <div className="app-shell">
      {isMenuOpen && (
        <div
          className="menu-overlay"
          onClick={() => { setIsMenuOpen(false); menuToggle.current?.focus() }}
        />
      )}

      <aside ref={settingsSidebar} id="settings-sidebar" inert={!isMenuOpen} className={`sidebar ${isMenuOpen ? 'sidebar-open' : ''}`}>
        <div className="brand">
          <div className="brand-icon">C</div>
          <span>CineLibrary</span>
        </div>

        <nav aria-label="Настройки" className="settings-navigation">
          <div className="sidebar-label">Настройки</div>
          {([
            ['telegram', 'Telegram-бот', 'Бот и уведомления', 'M21 3 3 10l7 3 3 7 8-17ZM10 13l6-6'],
            ['api', 'Внешние API', 'Replicate и TMDB', 'M15 3a6 6 0 0 0-5.6 8.2L3 17.6V21h3.4l1.5-1.5v-2h2v-2l2.1-2.1A6 6 0 1 0 15 3Zm2 4h.01'],
          ] as const).map(([kind, title, description, icon]) => (
            <button key={kind} type="button" className="nav-item settings-link" aria-haspopup="dialog"
              aria-expanded={connectionDialog === kind}
              onClick={() => openConnectionDialog(kind)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon} /></svg>
              <span><strong>{title}</strong><small>{description}</small></span>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
            </button>
          ))}
        </nav>
      </aside>


      <main className="main-content">
        <header className="topbar">
          <button
            ref={menuToggle} className="menu-toggle"
            aria-expanded={isMenuOpen} aria-controls="settings-sidebar"
            onClick={() => setIsMenuOpen(!isMenuOpen)}
            aria-label="Открыть меню"
          >
            ☰
          </button>

          <div className="breadcrumb">
            Моя коллекция / Главная
          </div>

          <div className="profile">
            <div className="profile-avatar">U</div>
          </div>
        </header>

        <section className="welcome-section">
          <CineLibraryHero />

          <div className="welcome-actions">
            <button
              className="library-import-button"
              title="Добавить просмотренные фильмы" onClick={() => setIsLibraryImportOpen(true)}
            >
              Добавить фильмы
            </button>
            <MediaSyncDialog onCatalogRefresh={() => setCatalogRevision((revision) => revision + 1)}
              onSelectStatus={showMediaStatus} />
            <button
              ref={recommendationOpener}
              className="add-button"
              onClick={() => {
                setProfileAvailability(null)
                setProfileAvailabilityFailed(false)
                setIsRecommendationOpen(true)
              }}
            >
              Подобрать фильмы
            </button>
          </div>
        </section>

        <section className="content-section">
          <div className="section-heading">
            <div>
              <h2 ref={libraryHeading} tabIndex={-1}>{mediaStatus ? availabilityLabels[mediaStatus] : 'Моя библиотека'}</h2>

              {!catalogLoading && <p aria-live="polite">Найдено: {movies.length} из {catalogMovies.length}</p>}
            </div>
            <button type="button" className="catalog-trigger"
              onClick={() => showMediaStatus(mediaStatus ? '' : 'available')}>
              {mediaStatus ? 'Моя библиотека' : 'На диске'}
            </button>
          </div>
          <CatalogControls key={mediaStatus} f={filters} change={(next) => { setWatchNotice(null); setFilters(next) }}
            genres={knownGenres.options} search={search}
            setSearch={(next) => { setWatchNotice(null); setSearch(next) }} sort={sort} setSort={setSort} />

          <div className="catalog-watch-notice" role="status">
            {watchNotice && filters.watch && watchNotice.watched !== (filters.watch === 'yes')
              ? `«${watchNotice.title}» теперь в статусе «${watchLabels[watchNotice.watched ? 'yes' : 'no']}» и скрыт фильтром просмотра.`
              : null}
          </div>

          {catalogError && <div className="library-message error-message">{catalogError}</div>}

          {catalogLoading && (
            <div className="library-message">{mediaStatus ? 'Загрузка медиатеки…' : 'Загрузка библиотеки…'}</div>
          )}

          {!catalogLoading && !catalogError && movies.length === 0 && (
            <div className="library-message">Фильмы не найдены.</div>
          )}

          <div className="movie-grid">
            {movies.map((movie) => {
              const availability = catalogAvailability(movie.availability)
              return <article
                className="movie-card"
                key={movie.id}
              >
                <button
                  className="movie-poster-button"
                  onClick={() => openMovie(movie)}
                  aria-label={`Подробнее о фильме ${movie.title}`}
                >
                  <div
                    className="movie-poster"
                  >
                    <img
                      src={movie.poster ?? undefined}
                      alt={movie.title}
                    />

                    {movie.tmdbRating !== null && <div className="movie-rating" aria-label={`Рейтинг TMDB ${movie.tmdbRating}`}>★ {movie.tmdbRating.toFixed(1)}</div>}
                  </div>
                </button>

                <div className="movie-info">
                  <h3 title={movie.title}>{movie.title}</h3>

                  <p>
                    {movie.year} · {movie.genre}
                  </p>
                  <div className="catalog-statuses">
                    <span className={'disk-' + availability} title={availabilityDescriptions[availability]}>
                      <CatalogIcon name="film"/>{availabilityLabels[availability]}
                    </span>
                    <span className={movie.hasPersonalMarks ? 'personal-marks-present' : undefined} title={marksDescription}>
                      <CatalogIcon name={movie.hasPersonalMarks ? 'marked' : 'empty'}/>{marksLabels[movie.hasPersonalMarks ? 'yes' : 'no']}
                    </span>
                  </div>
                  {(movie.inLibrary || movie.availability === 'available') && <div className="catalog-actions">
                  <button type="button" className={movie.watched ? 'watch-status-button' : 'watch-status-button watch-wanted'}
                    aria-label={`${movie.title}: ${!movie.inLibrary ? 'отметить просмотренным'
                      : movie.watched ? 'отметить «Хочу посмотреть»' : 'отметить «Посмотрел»'}`}
                    disabled={changingWatchId !== null}
                    onClick={async () => {
                      setChangingWatchId(movie.id)
                      setWatchNotice(null)
                      try {
                        const saved = await applyUserData(movie, { watched: !movie.watched })
                        if (saved) setWatchNotice(saved)
                      }
                      finally { setChangingWatchId(null) }
                    }}>
                    <CatalogIcon name={movie.watched ? 'eye' : 'bookmark'}/>
                    <span>{changingWatchId === movie.id ? 'Сохраняем…'
                      : !movie.inLibrary ? 'Отметить просмотренным' : watchLabels[movie.watched ? 'yes' : 'no']}</span>
                  </button>
                    {movie.inLibrary && <CatalogMenu label={'Действия: '+movie.title} value="⋮">{close =>
                      <button className="catalog-delete" disabled={changingWatchId !== null} onClick={async () => {
                        close()
                        if (!window.confirm('Удалить «'+movie.title+'» из личной библиотеки? Просмотр, оценка, теги и комментарий будут удалены. Файлы на диске сохранятся.')) return
                        try {
                          const response = await fetch('/api/movies/'+movie.id+'/library-entry', {method:'DELETE'})
                          if (!response.ok) throw new Error()
                          setKnownMovies(items => items.filter(item => item.id !== movie.id))
                          setCatalogRevision(revision => revision+1)
                        } catch { setError('Не удалось удалить фильм из личной библиотеки.') }
                      }}><CatalogIcon name="trash"/>Удалить из каталога</button>}</CatalogMenu>}
                  </div>}
                </div>
              </article>
            })}
          </div>
        </section>
      </main>

      {isLibraryImportOpen && (
        <div
          className="movie-modal-overlay"
          onClick={() => setIsLibraryImportOpen(false)}
        >
          <section
            className="movie-modal library-import-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="library-import-title"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="movie-modal-close"
              onClick={() => setIsLibraryImportOpen(false)}
              aria-label="Закрыть добавление фильмов"
            >
              ×
            </button>
            <div className="eyebrow">MOVIE LIBRARIAN 1</div>
            <h2 id="library-import-title">Добавить просмотренные фильмы</h2>
            <label className="library-import-field">
              <span>Список фильмов</span>
              <textarea
                rows={10}
                value={libraryImportText}
                disabled={isLibraryImportRunning}
                onChange={(event) => setLibraryImportText(event.target.value)}
                placeholder="Вставьте список фильмов"
              />
            </label>

            {libraryImportLogs.length > 0 && (
              <div className="recommendation-log" aria-live="polite">
                <strong>Ход добавления</strong>
                <ol>
                  {libraryImportLogs.map((entry) => (
                    <li key={entry.sequence}>
                      <time>{new Date(entry.createdAt).toLocaleTimeString('ru-RU')}</time>
                      <span>{entry.message}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {libraryImportItems.length > 0 && (
              <div className="library-import-results">
                {libraryImportItems.map((item, index) => (
                  <article key={`${item.inputText}-${index}`}>
                    <strong>{item.title || item.inputText}</strong>
                    <span>
                      {item.status === 'imported' && 'Добавлен в дневник'}
                      {item.status === 'updated' && 'Уже был в базе — отмечен просмотренным'}
                      {item.status === 'ambiguous' && 'Не удалось однозначно определить'}
                      {item.status === 'not_found' && 'Не найден'}
                      {item.status === 'failed' && 'Ошибка обработки'}
                    </span>
                    {item.issues.length > 0 && <small>{item.issues.join(' ')}</small>}
                    {item.status === 'ambiguous' && item.candidates.length > 0 && (
                      <div className="library-import-candidates">
                        <strong>Выберите подходящий вариант</strong>
                        <div>
                          {item.candidates.map((candidate) => {
                            const selected = selectedImportCandidateIds.has(candidate.tmdbId)
                            return (
                              <label
                                className={selected ? 'is-selected' : ''}
                                key={candidate.tmdbId}
                              >
                                <input
                                  type="checkbox"
                                  checked={selected}
                                  disabled={isLibraryImportRunning}
                                  onChange={() => setSelectedImportCandidateIds((currentIds) => {
                                    const nextIds = new Set(currentIds)
                                    if (nextIds.has(candidate.tmdbId)) {
                                      nextIds.delete(candidate.tmdbId)
                                    } else {
                                      nextIds.add(candidate.tmdbId)
                                    }
                                    return nextIds
                                  })}
                                />
                                <span>
                                  <b>{candidate.originalTitle}</b>
                                  <small>{candidate.releaseYear || 'Год неизвестен'}</small>
                                </span>
                              </label>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}

            {libraryImportError && (
              <p className="configurator-error">{libraryImportError}</p>
            )}

            <div className="configurator-actions">
              {isLibraryImportRunning ? (
                <button
                  type="button"
                  className="configurator-stop"
                  disabled={isStoppingLibraryImport}
                  onClick={stopLibraryImport}
                >
                  {isStoppingLibraryImport ? 'Останавливаем…' : 'Прервать'}
                </button>
              ) : (
                <button
                  type="button"
                  className="configurator-primary"
                  disabled={!libraryImportText.trim()}
                  onClick={submitLibraryImport}
                >
                  Добавить фильмы
                </button>
              )}
            </div>
            {!isLibraryImportRunning && selectedImportCandidateIds.size > 0 && (
              <div className="library-import-batch-action">
                <span>Выбрано вариантов: {selectedImportCandidateIds.size}</span>
                <button type="button" onClick={() => void submitSelectedImportCandidates()}>
                  Добавить выбранные в каталог
                </button>
              </div>
            )}
          </section>
        </div>
      )}

      {isRecommendationOpen && (
        <div
          className="recommendation-overlay"
          onClick={closeRecommendation}
        >
          <section
            className={`recommendation-modal ${
              recommendationResult ? 'has-results' : ''
            }`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="recommendation-title"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key !== 'Tab' || event.defaultPrevented) return
              const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
                'button, input, select, textarea, a[href], [tabindex]',
              )).filter(element => element.tabIndex >= 0 && !element.matches(':disabled')
                && element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible')
              const first = focusable[0]
              const last = focusable.at(-1)
              const boundary = event.shiftKey ? first : last
              const next = event.shiftKey ? last : first
              if (next && document.activeElement === boundary) {
                event.preventDefault()
                next.focus()
              }
            }}
          >
            <button
              type="button"
              className="movie-modal-close"
              onClick={closeRecommendation}
              aria-label="Закрыть подбор фильмов"
            >
              ×
            </button>

            <header className="recommendation-header">
              <h2 id="recommendation-title" ref={recommendationHeading} tabIndex={-1}>
                {recommendationResult ? 'Рекомендации' : 'Подбор фильмов'}
              </h2>
            </header>

            {!recommendationResult && (
              <nav className="configurator-steps" aria-label="Шаги подбора фильмов">
                {configuratorCards.map((card, index) => (
                  <button
                    key={card.id}
                    type="button"
                    className={visitedConfiguratorSteps.includes(index) ? 'is-visited' : undefined}
                    aria-current={!isConfiguratorSummary && index === configuratorStep ? 'step' : undefined}
                    disabled={isRecommending}
                    onClick={() => goToConfiguratorStep(index, isConfiguratorSummary || isEditingConfiguratorStep)}
                  >
                    {card.title}
                  </button>
                ))}
              </nav>
            )}

            {recommendationResult ? (
              <RecommendationResults
                key={recommendationResult.sessionId}
                result={recommendationResult}
                requestedCount={submittedRecommendation?.limit ?? recommendationCount}
                knownMovies={knownMovies}
                activeDownloadIds={activeDownloadIds}
                onDownloadsConfirmed={rememberActiveDownloads}
                onBack={() => setRecommendationResult(null)}
              />
            ) : isConfiguratorSummary ? (
              <section className="configurator-page">
                <div className="configurator-content configurator-summary" ref={configuratorContent}>
                  <h3 ref={configuratorHeading} tabIndex={-1}>Параметры подбора</h3>
                  {configuratorCards.map((card, index) => {
                    const values = getConfiguratorValues(index)
                    return (
                    <article key={card.id}>
                      <div>
                        <strong>{card.title}</strong>
                        {values.length > 0
                          ? <ul>{values.map((value, position) => <li key={position}>{value}</li>)}</ul>
                          : <small>Не задано</small>}
                        {index === 2 && hiddenGenreCount > 0 && (
                          <small>За пределами выбранной категории · {hiddenGenreCount}</small>
                        )}
                        {index === 0 && configuratorProfiles.map((profile) => (
                          <small key={profile.option}>
                            {profile.summaryLabel} — {profileStatus(profile)}
                          </small>
                        ))}
                        {index === 3 && (
                          <small>Рекомендовать просмотренное — {allowPreviouslyWatched ? 'разрешено' : 'выключено'}</small>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={isRecommending}
                        onClick={() => goToConfiguratorStep(index, true)}
                        aria-label={`Изменить: ${card.title}`}
                      >
                        Изменить
                      </button>
                    </article>
                    )
                  })}

                  {recommendationLogs.length > 0 && (
                    <div className="recommendation-log" aria-live="polite">
                      <strong>Ход подбора</strong>
                      <ol>
                        {recommendationLogs.map((entry) => (
                          <li key={entry.sequence}>
                            <time>
                              {new Date(entry.createdAt).toLocaleTimeString('ru-RU')}
                            </time>
                            <span>{entry.message}</span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                  {recommendationError && (
                    <p className="configurator-error">{recommendationError}</p>
                  )}
                  {genreConflict && <p className="configurator-error" role="alert">{genreConflict}</p>}
                  {constraintError && <p className="configurator-error" role="alert">{constraintError}</p>}
                  {!hasCriteria && !profilesLoading && (
                    <p className="configurator-search-hint">Добавьте пожелание, ориентир, жанр или ограничение.</p>
                  )}

                  <label className="recommendation-count">
                    <span>Количество фильмов</span>
                    <select
                      value={recommendationCount}
                      disabled={isRecommending}
                      onChange={(event) =>
                        setRecommendationCount(Number(event.target.value))
                      }
                    >
                      {[3, 5, 10].map((count) => (
                        <option value={count} key={count}>{count}</option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="configurator-actions">
                  <button
                    type="button"
                    className="configurator-secondary"
                    disabled={isRecommending}
                    onClick={() => {
                      configuratorCards.forEach((_card, index) =>
                        clearConfiguratorCard(index),
                      )
                      goToConfiguratorStep(0)
                      setVisitedConfiguratorSteps([0])
                      setConfiguratorSearch('')
                      setReferenceFilters(initialFilters)
                      setReferenceSort('rating_desc')
                      setReferenceVisibleCount(referencePageSize)
                      setProfileChoices({})
                      setRecommendationCount(5)
                      setSubmittedRecommendation(null)
                      setRecommendationError('')
                      setRecommendationLogs([])
                    }}
                  >
                    Начать заново
                  </button>
                  {isRecommending ? (
                    <button
                      type="button"
                      className="configurator-stop"
                      disabled={isStoppingRecommendation}
                      onClick={stopRecommendationRequest}
                    >
                      {isStoppingRecommendation ? 'Останавливаем…' : 'Прервать'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="configurator-primary"
                      onClick={submitRecommendationRequest}
                      disabled={!canSubmitRecommendation}
                    >
                      Подобрать фильмы
                    </button>
                  )}
                </div>
              </section>
            ) : (
              <section className="configurator-page">
                <div className="configurator-content configurator-card" ref={configuratorContent}>
                  <div className="configurator-card-heading">
                    <h3 ref={configuratorHeading} tabIndex={-1}>{configuratorCards[configuratorStep].question}</h3>
                  </div>

                  {configuratorStep === 0 && (
                    <>
                      <label className="configurator-wish">
                        <span>Пожелание (необязательно)</span>
                        <textarea
                          rows={5}
                          maxLength={4000}
                          value={configuratorWish}
                          onChange={(event) => setConfiguratorWish(event.target.value)}
                          placeholder="Умный детектив с лёгким юмором, необычным сюжетом и без тяжёлого финала"
                        />
                      </label>
                      <div className="configurator-profiles">
                        {configuratorProfiles.map((profile) => {
                          const available = Boolean(profileAvailability?.[profile.availability])
                          const showUnavailable = !profilesLoading && !profileAvailabilityFailed && !available
                          return (
                            <div key={profile.option}>
                              <label>
                                <input
                                  type="checkbox"
                                  role="switch"
                                  disabled={!available}
                                  checked={profileOptions[profile.option]}
                                  aria-describedby={showUnavailable ? profile.option : undefined}
                                  onChange={(event) => {
                                    const checked = event.target.checked
                                    setProfileChoices((choices) => ({ ...choices, [profile.option]: checked }))
                                  }}
                                />
                                <span>{profile.label}</span>
                              </label>
                              {showUnavailable && <small id={profile.option}>{profile.unavailable}</small>}
                            </div>
                          )
                        })}
                        <div role="status">
                          {profilesLoading && <small>Проверяем доступность профилей…</small>}
                          {profileAvailabilityFailed && <small>Не удалось проверить доступность профилей.</small>}
                        </div>
                      </div>
                    </>
                  )}

                  {configuratorStep === 1 && (
                    <div className="configurator-selector">
                      <div className="configurator-library-controls">
                        <input
                          type="search"
                          value={configuratorSearch}
                          onChange={(event) => {
                            setConfiguratorSearch(event.target.value)
                            setReferenceVisibleCount(referencePageSize)
                          }}
                          placeholder="Название, актёр или режиссёр"
                          aria-label="Поиск ориентира среди просмотренных"
                        />
                        <CatalogCategoryMenu category={referenceFilters.category} change={(category) => {
                          setReferenceFilters((filters) => ({ ...filters, category }))
                          setReferenceVisibleCount(referencePageSize)
                        }} />
                        <CatalogGenresMenu genres={referenceGenres.options} value={referenceFilters} change={(value) => {
                          setReferenceFilters((filters) => ({ ...filters, ...value }))
                          setReferenceVisibleCount(referencePageSize)
                        }} />
                        <CatalogSortMenu sort={referenceSort} includeMarks={false} change={(sort) => {
                          setReferenceSort(sort)
                          setReferenceVisibleCount(referencePageSize)
                        }} />
                      </div>
                      {referenceSelections.length > 0 && (
                        <div className="configurator-reference-list">
                          <h4>Выбранные ориентиры</h4>
                          {referenceSelections.map((item) => {
                            const key = referenceKey(item)
                            return (
                              <article className="configurator-reference" key={key}>
                                <div className="configurator-reference-row">
                                  <ReferenceMovieInfo movie={item.movie} />
                                  <select
                                    aria-label={'Полярность: ' + item.movie.title}
                                    value={item.relation}
                                    onChange={(event) => changeReference(key, {
                                      relation: event.target.value === 'avoid' ? 'avoid' : 'similar',
                                    })}
                                  >
                                    <option value="similar">Положительный</option>
                                    <option value="avoid">Отрицательный</option>
                                  </select>
                                  <button
                                    type="button"
                                    className="configurator-secondary"
                                    aria-label={'Удалить: ' + item.movie.title}
                                    onClick={() => setReferenceSelections((current) =>
                                      current.filter((selection) => referenceKey(selection) !== key))}
                                  >
                                    Удалить
                                  </button>
                                </div>
                                <input
                                  type="text"
                                  aria-label={'Пояснение: ' + item.movie.title}
                                  placeholder={item.relation === 'similar' ? 'Что понравилось? (необязательно)'
                                    : 'Чего избегать? (необязательно)'}
                                  maxLength={500}
                                  value={item.note}
                                  onChange={(event) => changeReference(key, { note: event.target.value })}
                                />
                              </article>
                            )
                          })}
                        </div>
                      )}
                      <div className="configurator-reference-list">
                        <h4>Просмотренное</h4>
                        {isLoading && <p role="status">Загружаем библиотеку…</p>}
                        {!isLoading && referenceResults.length === 0 && (
                          <p className="configurator-search-hint">Среди просмотренного ничего не найдено.</p>
                        )}
                        {referenceResults.slice(0, referenceVisibleCount).map((movie) => {
                          const { mediaType, tmdbId } = movie
                          const identity = mediaType && tmdbId && tmdbId > 0 ? { mediaType, tmdbId } : null
                          const key = identity && referenceKey(identity)
                          const selected = key && referenceSelections.some((item) => referenceKey(item) === key)
                          return (
                            <div className="configurator-reference-row" key={movie.id}>
                              <ReferenceMovieInfo movie={movie} />
                              {identity ? (
                                <button
                                  type="button"
                                  className="configurator-secondary"
                                  disabled={Boolean(selected)}
                                  aria-label={(selected ? 'Выбран: ' : 'Добавить: ') + movie.title}
                                  onClick={() => setReferenceSelections((current) => current.some((item) => referenceKey(item) === key)
                                    ? current
                                    : [...current, { ...identity, movie, relation: 'similar', note: '' }])}
                                >
                                  {selected ? 'Выбран' : 'Добавить'}
                                </button>
                              ) : <small>Тип или ID TMDB неизвестен</small>}
                            </div>
                          )
                        })}
                        {referenceResults.length > referenceVisibleCount && (
                          <button type="button" className="configurator-secondary"
                            onClick={() => setReferenceVisibleCount((visible) => visible + referencePageSize)}>
                            Показать ещё
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {configuratorStep === 2 && (
                    <div className="configurator-selector">
                      {genreLoadError && (
                        <>
                          <p className="configurator-error" role="alert">{genreLoadError}</p>
                          <button type="button" className="configurator-secondary" onClick={() => {
                            setGenreLoadError('')
                            setGenreLoadAttempt((attempt) => attempt + 1)
                          }}>Повторить загрузку</button>
                        </>
                      )}
                      {!genreDictionary && !genreLoadError && <p role="status">Загружаем жанры TMDB…</p>}
                      {genreDictionary && (
                        <>
                          <div className="configurator-genre-toolbar">
                            <CatalogCategoryMenu category={category ?? ''} change={changeRecommendationCategory} />
                            <div className="configurator-genre-legend" role="group" aria-label="Состояния жанра">
                              {genreStates.map((state) => <span key={state.id} data-state={state.id}>{state.label}</span>)}
                            </div>
                            <button
                              type="button"
                              className="configurator-secondary"
                              disabled={Object.keys(genreSelections).length === 0}
                              onClick={() => setGenreSelections({})}
                            >Сбросить жанры</button>
                          </div>
                          <p className="configurator-search-hint">Нажмите на жанр, чтобы сменить его состояние.</p>
                          {hiddenGenreCount > 0 && (
                            <p role="status">За пределами категории · {hiddenGenreCount}. Выбор сохранён в черновике.</p>
                          )}
                          {genreConflict && <p className="configurator-error" role="alert">{genreConflict}</p>}
                          <div className="configurator-genre-grid">
                            {visibleRecommendationGenres.map((genre) => {
                              const state = genreStates.find((item) => item.id === genreSelections[genre.id]) ?? genreStates[0]
                              const type = genre.types.length === 1 ? genre.types[0] === 'movie' ? 'фильмы' : 'сериалы' : null
                              return (
                                <button
                                  key={genre.id}
                                  type="button"
                                  data-state={state.id}
                                  aria-label={[genre.name, type, state.label].filter(Boolean).join(', ')}
                                  onClick={() => setGenreSelections((current) => {
                                    const index = genreStates.findIndex((item) => item.id === (current[genre.id] ?? 'ignore'))
                                    const next = genreStates[(index + 1) % genreStates.length]
                                    if (next.id === 'ignore') {
                                      const selections = { ...current }
                                      delete selections[genre.id]
                                      return selections
                                    }
                                    return { ...current, [genre.id]: next.id }
                                  })}
                                >
                                  <strong>{genre.name}</strong>
                                  {type && <small>{type}</small>}
                                  <span>{state.label}</span>
                                </button>
                              )
                            })}
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {configuratorStep === 3 && (
                    <div className="configurator-constraints">
                      <CatalogCategoryMenu category={category ?? ''} change={changeRecommendationCategory} />
                      {([
                        ['yearFrom', 'Год выпуска от'],
                        ['yearTo', 'Год выпуска до'],
                      ] as const).map(([field, label]) => (
                        <label key={field}>
                          <span>{label}</span>
                          <input
                            type="number" min="1888" max="2200" step="1"
                            value={configuratorConstraints[field]}
                            aria-invalid={Boolean(yearError)}
                            onChange={event => setConfiguratorConstraints(current => ({ ...current, [field]: event.target.value }))}
                          />
                        </label>
                      ))}
                      {constraintPickers ? (
                        <>
                          <ConstraintMenu
                            label="Страна производства" options={constraintPickers.countries}
                            value={country} change={value => setConfiguratorConstraints(current => ({ ...current, country: value }))}
                          />
                          <ConstraintMenu
                            label="Оригинальный язык" options={constraintPickers.languages}
                            value={originalLanguage} change={value => setConfiguratorConstraints(current => ({ ...current, originalLanguage: value }))}
                          />
                          <ConstraintMenu
                            label="Возрастной рейтинг" options={visibleAgeRatings ?? []}
                            value={ageRating ? ageRating.country + ':' + ageRating.rating : null}
                            change={value => {
                              const option = constraintPickers.ageRatings.find(item => item.id === value)
                              setConfiguratorConstraints(current => ({
                                ...current, ageRating: option ? { country: option.country, rating: option.rating } : null,
                              }))
                            }}
                          />
                        </>
                      ) : (
                        <div className="configurator-constraint-status">
                          {constraintLoadError ? (
                            <>
                              <p className="configurator-error" role="alert">{constraintLoadError}</p>
                              <button className="configurator-secondary" type="button" onClick={() => {
                                setConstraintLoadError('')
                                setConstraintLoadAttempt(attempt => attempt + 1)
                              }}>Повторить загрузку</button>
                            </>
                          ) : <p role="status">Загружаем страны, языки и возрастные рейтинги TMDB…</p>}
                        </div>
                      )}
                      <div className="configurator-constraint-toggles">
                        <label className="configurator-constraint-toggle">
                          <input
                            type="checkbox" role="switch" checked={minTmdbRating !== null}
                            onChange={event => {
                              const enabled = event.target.checked
                              setConfiguratorConstraints(current => ({ ...current, minTmdbRating: enabled ? 6 : null }))
                            }}
                          />
                          Минимальный рейтинг TMDB
                        </label>
                        {minTmdbRating !== null && (
                          <label>
                            <span>Рейтинг TMDB от {minTmdbRating.toLocaleString('ru-RU')}</span>
                            <input
                              type="range" min="0" max="10" step="0.5" value={minTmdbRating}
                              aria-label="Значение минимального рейтинга TMDB"
                              onChange={event => {
                                const rating = Number(event.target.value)
                                setConfiguratorConstraints(current => ({ ...current, minTmdbRating: rating }))
                              }}
                            />
                          </label>
                        )}
                        <label className="configurator-constraint-toggle">
                          <input
                            type="checkbox" role="switch" checked={allowPreviouslyWatched}
                            onChange={event => {
                              const checked = event.target.checked
                              setConfiguratorConstraints(current => ({ ...current, allowPreviouslyWatched: checked }))
                            }}
                          />
                          Разрешить рекомендации просмотренных произведений
                        </label>
                      </div>
                      {constraintError && <p className="configurator-error configurator-constraint-status" role="alert">{constraintError}</p>}
                    </div>
                  )}

                </div>
                <div className="configurator-actions">
                  <button
                    type="button"
                    className="configurator-secondary"
                    disabled={!isEditingConfiguratorStep && configuratorStep === 0}
                    onClick={() => {
                      if (isEditingConfiguratorStep) {
                        showConfiguratorSummary()
                      } else {
                        goToConfiguratorStep(configuratorStep - 1)
                      }
                    }}
                  >
                    {isEditingConfiguratorStep ? 'К сводке' : 'Назад'}
                  </button>
                  <button
                    type="button"
                    className="configurator-secondary"
                    onClick={finishConfiguratorCard}
                  >
                    Пропустить
                  </button>
                  {!isEditingConfiguratorStep && configuratorStep < configuratorCards.length - 1 && (
                    <button type="button" className="configurator-secondary" onClick={showConfiguratorSummary}>
                      К сводке
                    </button>
                  )}
                  <button
                    type="button"
                    className="configurator-primary"
                    onClick={finishConfiguratorCard}
                  >
                    {isEditingConfiguratorStep
                      ? 'Сохранить'
                      : configuratorStep === configuratorCards.length - 1
                        ? 'К сводке'
                        : 'Далее'}
                  </button>
                </div>
              </section>
            )}
          </section>
        </div>
      )}

      {selectedMovie && (
        <MovieDetailCard
          profile="catalog"
          hidden={personOpen}
          movie={selectedMovie}
          config={{
            availabilityLabel: selectedMovie.id > 0
              ? availabilityLabels[catalogAvailability(selectedMovie.availability)]
              : null,
            showPersonalImpressions: selectedMovie.inLibrary,
          }}
          actions={{
            onClose: closeMovie,
            onEnlargePoster: (src, alt) => setEnlargedImage({ src, alt }),
            onOpenPerson: openPerson,
            onRequestDownload: submitDownloadRequest,
            onDownloadReview: submitDownloadReview,
          }}
          closeButtonRef={movieCloseButtonRef}
          {...getDownloadState(selectedMovieTmdbId, selectedMovie.availability)}
          editor={{
            isMovieEditing,
            draftPersonalRating,
            draftTagCodes,
            draftComment,
            tasteTags,
            startMovieEditing,
            cancelMovieEditing,
            saveMovieEditing,
            setDraftPersonalRating,
            toggleTasteTag,
            setDraftComment,
          }}
        />
      )}

      {selectedPerson && (
        <div
          className="person-modal-overlay"
          hidden={filmographyDetailOpen}
          onClick={closePerson}
        >
          <div
            className="person-modal"
            ref={personDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={
              selectedPerson.creditType === 'director'
                ? `Карточка режиссёра ${selectedPerson.displayName}`
                : `Карточка актёра ${selectedPerson.displayName}`
            }
            onClick={(event) => event.stopPropagation()}
          >
            <button
              ref={personCloseButtonRef}
              className="movie-modal-close"
              onClick={closePerson}
              aria-label="Закрыть карточку"
            >
              ×
            </button>

            {isPersonLoading && (
              <p className="person-modal-message">Загружаем карточку…</p>
            )}

            {personError && !personDetails?.filmographyUnavailable && (
              <p className="person-modal-message person-modal-error">
                {personError}
                {selectedPerson.personId !== null && (
                  <button type="button" className="catalog-reset" onClick={retryPerson}>Повторить</button>
                )}
              </p>
            )}

            {personDetails && (
              <>
                <div className="person-modal-hero">
                  {personDetails.profileUrl ? (
                    <button
                      type="button"
                      className="image-zoom-button"
                      onClick={() =>
                        setEnlargedImage({
                          src: personDetails.profileUrl as string,
                          alt: personDetails.displayName,
                        })
                      }
                      aria-label={`Увеличить фото ${personDetails.displayName}`}
                    >
                      <img
                        className="person-profile-photo"
                        src={personDetails.profileUrl}
                        alt={personDetails.displayName}
                      />
                    </button>
                  ) : (
                    <div className="person-profile-photo person-photo-fallback">
                      Фото отсутствует
                    </div>
                  )}

                  <div className="person-modal-summary">
                    <h2>{personDetails.displayName}</h2>
                    {personDetails.displayName !== personDetails.name && (
                      <p className="person-original-name">{personDetails.name}</p>
                    )}
                    {personDetails.knownForDepartment && (
                      <p>{personDepartmentNames[personDetails.knownForDepartment] ?? personDetails.knownForDepartment}</p>
                    )}
                    {personDetails.birthday && (
                      <p>
                        {personDetails.deathday
                          ? `${formatPersonDate(personDetails.birthday)} — ${formatPersonDate(personDetails.deathday)}`
                          : formatPersonBirth(personDetails.birthday)}
                      </p>
                    )}
                    {!personDetails.birthday && personDetails.deathday && (
                      <p>{formatPersonDate(personDetails.deathday)}</p>
                    )}
                    {personDetails.placeOfBirth && <p>{personDetails.placeOfBirth}</p>}
                    {personDetails.biography && (
                      <div className="person-biography">
                        <p className={!biographyExpanded && longBiography ? 'person-biography-clamped' : undefined}>
                          {personDetails.biography}
                        </p>
                        {longBiography && (
                          <button type="button" className="catalog-reset" aria-expanded={biographyExpanded}
                            onClick={() => setBiographyExpanded(expanded => !expanded)}>
                            {biographyExpanded ? 'Свернуть' : 'Читать биографию полностью'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <section className="person-modal-section">
                  <h3>Фильмография</h3>
                  {personDetails.filmographyUnavailable ? (
                    <div className="person-modal-error" role="status">
                      Не удалось загрузить фильмографию.
                      <button type="button" className="catalog-reset" disabled={isPersonLoading} onClick={retryPerson}>
                        Повторить
                      </button>
                    </div>
                  ) : (
                    <PersonFilmography
                      key={personDetails.id}
                      items={personDetails.filmography}
                      onEnterRow={hoverFilmographyItem}
                      onLeaveRow={scheduleFilmographyPreviewClose}
                      onOpenPreview={openFilmographyPreview}
                      previewKey={filmographyPreview ? `${previewMediaType}:${previewWorkId}` : undefined}
                      onOpenRow={openFilmographyDetail}
                    />
                  )}
                </section>
              </>
            )}
          </div>
        </div>
      )}

      {filmographyDetail && (
        <MovieDetailCard
          profile="filmography"
          work={filmographyDetail.work}
          detailsUnavailable={filmographyDetail.detailsUnavailable}
          closeButtonRef={filmographyCloseButtonRef}
          {...getFilmographyDownloadState(filmographyDetail.work)}
          actions={{
            onClose: () => setFilmographyDetail(null),
            onEnlargePoster: (src, alt) => setEnlargedImage({ src, alt }),
            onRequestDownload: submitDownloadRequest,
            onDownloadReview: submitDownloadReview,
          }}
        />
      )}

      {!filmographyDetailOpen && filmographyPreview && (
        <MoviePreview
          key={`${previewMediaType}:${previewWorkId}`}
          movie={filmographyPreview.work}
          anchor={filmographyPreview.anchor}
          manual={filmographyPreview.manual}
          documentary={filmographyPreview.documentary}
          {...getFilmographyDownloadState(filmographyPreview.work)}
          actions={{
            onClose: closeFilmographyPreview,
            onPointerEnter: clearPreviewTimer,
            onPointerLeave: scheduleFilmographyPreviewClose,
            onRequestDownload: submitDownloadRequest,
            onDownloadReview: submitDownloadReview,
          }}
        />
      )}

      {connectionDialog === 'telegram' && <TelegramDialog onClose={closeConnectionDialog} />}
      {connectionDialog === 'api' && <ExternalAPIDialog onClose={closeConnectionDialog} />}

      {enlargedImage && (
        <div
          className="image-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`Увеличенное изображение: ${enlargedImage.alt}`}
          onClick={() => setEnlargedImage(null)}
        >
          <button
            type="button"
            className="image-lightbox-close"
            onClick={() => setEnlargedImage(null)}
            aria-label="Закрыть увеличенное изображение"
          >
            ×
          </button>
          <img
            src={enlargedImage.src}
            alt={enlargedImage.alt}
            onClick={(event) => event.stopPropagation()}
          />
        </div>
      )}
    </div>
  )
}

export default App

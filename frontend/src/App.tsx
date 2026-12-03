
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import { CatalogControls, CatalogIcon, CatalogMenu, CatalogSortMenu } from './components/CatalogControls'
import {
  availabilityDescriptions, availabilityLabels, compareMovies, initialFilters, marksDescription,
  marksLabels, matchesCatalog, savedSort, watchLabels, type CatalogSort,
} from './data/catalogFilters'
import { ExternalAPIDialog, TelegramDialog } from './components/ConnectionSettings'
import { MovieDetailCard } from './components/MovieDetailCard'
import { PersonFilmography } from './components/PersonFilmography'
import { RecommendationResults } from './components/RecommendationResults'
import {
  loadDownloadRequests,
  loadTasteTags,
  loadMovies,
  requestMoviesByTmdb,
  saveUserData,
  type MovieView,
  type TasteTagDefinition,
} from './data/movieApi'
import type {
  AvailabilityStatus,
  MovieCredit,
  MovieUserDataUpdate,
} from './data/movieCatalog'
import {
  loadFilmographyWork,
  loadPerson,
  type FilmographyWork,
  type PersonFilmographyItem,
  type PersonRecord,
} from './data/personApi'
import {
  cancelRecommendationJob,
  loadRecommendationJob,
  startRecommendationJob,
  type RecommendationJobLog,
  type RecommendationResponse,
} from './data/recommendationApi'
import {
  cancelLibraryImport,
  loadLibraryImport,
  startCandidateLibraryImport,
  startLibraryImport,
  getMediaSyncSettings,
  browseMediaFolders,
  saveMediaSyncSettings,
  runMediaSync,
  type MediaFolders,
  type LibraryImportItem,
  type LibraryImportLog,
} from './data/librarianApi'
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
  title: string
  originalTitle: string
  year: number | null
  poster: string | null
  genres: string[]
  rating: number | null
  overview: string
  inLibrary: boolean
  availability: AvailabilityStatus | null
  mediaType: FilmographyWork['mediaType']
  tmdbMovieId: number
  top: number | undefined
  bottom: number | undefined
  maxHeight: number
  left: number
  width: number
}

type ReferenceRelation = 'similar' | 'avoid'
type PreferenceRelation = 'prefer' | 'require' | 'exclude'

interface ConfiguratorSelection<Relation extends string> {
  id: string
  label: string
  relation: Relation
}

const configuratorCards = [
  { id: 'wish', title: 'Пожелание', question: 'Какой фильм вы хотите посмотреть?' },
  {
    id: 'references',
    title: 'Фильмы-ориентиры',
    question: 'На какие просмотренные фильмы стоит ориентироваться?',
  },
  { id: 'genres', title: 'Жанры', question: 'Какие жанры учитывать?' },
  {
    id: 'constraints',
    title: 'Дополнительные ограничения',
    question: 'Есть ли дополнительные ограничения?',
  },
]

function CineLibraryHero() {
  return (
    <div className="cinelibrary-hero">
      <CineLibraryWordmark variant={getTypographyVariant(16)} />
      <p className="cinelibrary-tagline">Ваша личная история кино</p>
    </div>
  )
}

function App() {
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [connectionDialog, setConnectionDialog] = useState<'telegram' | 'api' | null>(null)
  const menuToggle = useRef<HTMLButtonElement>(null)
  const settingsSidebar = useRef<HTMLElement>(null)
  useEffect(() => {
    if (isMenuOpen) settingsSidebar.current?.querySelector('button')?.focus()
  }, [isMenuOpen])

  const [knownMovies, setKnownMovies] = useState<MovieView[]>([])
  const [changingWatchId, setChangingWatchId] = useState<number | null>(null)
  const [watchNotice, setWatchNotice] = useState<MovieView | null>(null)
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState(initialFilters)
  const [sort, setSort] = useState<CatalogSort>(savedSort)
  const movies = useMemo(() => knownMovies
    .filter(movie => matchesCatalog(movie, filters, search))
    .sort((a, b) => compareMovies(a, b, sort)), [knownMovies, filters, search, sort])
  const knownGenres = Array.from(new Set(knownMovies.flatMap(movie => movie.genres))).sort((a,b) => a.localeCompare(b,'ru'))
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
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
    work: FilmographyWork
    detailsUnavailable: boolean
  } | null>(null)
  const personDialogRef = useRef<HTMLDivElement>(null)
  const filmographyCloseButtonRef = useRef<HTMLButtonElement>(null)
  const filmographyReturnRef = useRef<{ row: HTMLButtonElement; scrollTop: number } | null>(null)
  const [requestedMovieIds, setRequestedMovieIds] = useState<Set<number>>(
    new Set(),
  )
  const [requestingMovieId, setRequestingMovieId] = useState<number | null>(null)
  const [failedDownloadMovieId, setFailedDownloadMovieId] = useState<number | null>(null)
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
  const [catalogRevision, setCatalogRevision] = useState(0)
  const [configuratorStep, setConfiguratorStep] = useState(0)
  const [configuratorWish, setConfiguratorWish] = useState('')
  const [referenceSelections, setReferenceSelections] =
    useState<ConfiguratorSelection<ReferenceRelation>[]>([])
  const [genreSelections, setGenreSelections] =
    useState<ConfiguratorSelection<PreferenceRelation>[]>([])
  const [configuratorSearch, setConfiguratorSearch] = useState('')
  const [referenceGenre, setReferenceGenre] = useState('')
  const [referenceSort, setReferenceSort] = useState<CatalogSort>('rating_desc')
  const [genreCandidate, setGenreCandidate] = useState('')
  const [genreCandidateRelation, setGenreCandidateRelation] =
    useState<PreferenceRelation>('prefer')
  const [configuratorConstraints, setConfiguratorConstraints] = useState({
    yearFrom: '',
    yearTo: '',
    maxRuntimeMinutes: '',
    country: '',
    certification: '',
    language: '',
  })
  const [isConfiguratorSummary, setIsConfiguratorSummary] = useState(false)
  const [isEditingConfiguratorStep, setIsEditingConfiguratorStep] =
    useState(false)
  const [configuratorNotice, setConfiguratorNotice] = useState('')
  const [recommendationCount, setRecommendationCount] = useState(5)
  const [recommendationResult, setRecommendationResult] =
    useState<RecommendationResponse | null>(null)
  const [isRecommending, setIsRecommending] = useState(false)
  const [recommendationJobId, setRecommendationJobId] = useState<string | null>(null)
  const [recommendationLogs, setRecommendationLogs] =
    useState<RecommendationJobLog[]>([])
  const [isStoppingRecommendation, setIsStoppingRecommendation] = useState(false)
  const [recommendationError, setRecommendationError] = useState('')
  const [isMediaSettingsOpen, setIsMediaSettingsOpen] = useState(false)
  const [mediaRoot, setMediaRoot] = useState('')
  const [mediaExclusions, setMediaExclusions] = useState<string[]>([])
  const [mediaPicker, setMediaPicker] = useState<'root' | 'exclude' | null>(null)
  const [mediaFolders, setMediaFolders] = useState<MediaFolders | null>(null)
  const [isMediaSettingsBusy, setIsMediaSettingsBusy] = useState(false)
  const [mediaSettingsMessage, setMediaSettingsMessage] = useState('')
  const [isMediaSyncing, setIsMediaSyncing] = useState(false)
  const [mediaSyncMessage, setMediaSyncMessage] = useState('')
  const [mediaSyncLogs, setMediaSyncLogs] = useState<string[]>([])
  const mediaSyncProgress = Number(mediaSyncLogs.findLast((line) => /^\[\d+(?:\.\d+)?%\]/.test(line))?.match(/^\[(\d+(?:\.\d+)?)%\]/)?.[1] ?? 0)
  const mediaSyncLogList = useRef<HTMLOListElement>(null)
  const followMediaSyncLogs = useRef(true)
  useEffect(() => {
    const list = mediaSyncLogList.current
    if (list && followMediaSyncLogs.current) list.scrollTop = list.scrollHeight
  }, [mediaSyncLogs])
  const [mediaPending, setMediaPending] = useState<string[]>([])
  const movieCloseButtonRef = useRef<HTMLButtonElement>(null)
  const movieTriggerRef = useRef<HTMLElement | null>(null)
  const previewTimerRef = useRef<number | null>(null)
  const selectedMovieId = selectedMovie?.id
  const selectedMovieTmdbId = selectedMovie?.tmdbId ?? null

  const openMediaSettings = async () => {
    setIsMediaSettingsOpen(true)
    setMediaRoot('')
    setMediaExclusions([])
    setMediaSettingsMessage('')
    setIsMediaSettingsBusy(true)
    try {
      const settings = await getMediaSyncSettings()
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
    try {
      const settings = await saveMediaSyncSettings({ root, excluded })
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

  const syncMedia = async () => {
    setIsMediaSyncing(true)
    setMediaSyncMessage('Проверяем папку медиатеки…')
    setMediaSyncLogs([])
    followMediaSyncLogs.current = true
    setMediaPending([])
    try {
      const result = await runMediaSync(setMediaSyncLogs)
      if (Object.keys(result.errors).length) {
        setMediaSyncMessage(`Не удалось проверить папки: ${Object.keys(result.errors).join(', ')}.`)
      } else {
        setMediaSyncMessage(`Связано копий: ${result.matched}. Проверка наличия повторяется каждые 15 минут.`)
        setMediaPending(result.pending)
      }
    } catch (error) {
      setMediaSyncMessage(error instanceof Error ? error.message : 'Синхронизация не завершилась.')
    } finally {
      setCatalogRevision((revision) => revision + 1)
      setIsMediaSyncing(false)
    }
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
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current)
      previewTimerRef.current = null
    }
    setFilmographyPreview(null)
    setSelectedPerson(null)
    setPersonDetails(null)
    setIsPersonLoading(false)
    setPersonError('')
  }

  const openPerson = (person: MovieCredit) => {
    setBiographyExpanded(false)
    setFilmographyPreview(null)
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

  const openFilmographyDetail = (row: HTMLButtonElement, work: FilmographyWork) => {
    keepFilmographyPreviewOpen()
    setFilmographyPreview(null)
    filmographyReturnRef.current = {
      row,
      scrollTop: personDialogRef.current?.scrollTop ?? 0,
    }
    setFilmographyDetail({ work, detailsUnavailable: false })
  }

  const showFilmographyPreview = (
    element: HTMLElement,
    credit: PersonFilmographyItem,
  ) => {
    keepFilmographyPreviewOpen()
    const bounds = element.getBoundingClientRect()
    const width = Math.min(728, window.innerWidth - 32)
    const left = Math.min(
      Math.max(16, bounds.left),
      window.innerWidth - width - 16,
    )
    const spaceAbove = bounds.top - 16
    const spaceBelow = window.innerHeight - bounds.bottom - 16
    const showAbove = spaceAbove >= 312 || spaceAbove >= spaceBelow
    setFilmographyPreview({
      title: credit.title,
      originalTitle: credit.originalTitle,
      year: credit.releaseYear,
      poster: credit.posterUrl,
      genres: credit.genres,
      rating: credit.voteAverage,
      overview: credit.overview ?? '',
      inLibrary: credit.inLibrary,
      availability: credit.availability,
      mediaType: credit.mediaType,
      tmdbMovieId: credit.tmdbMovieId,
      top: showAbove ? undefined : bounds.bottom,
      bottom: showAbove ? window.innerHeight - bounds.top : undefined,
      maxHeight: showAbove ? spaceAbove : spaceBelow,
      left,
      width,
    })
  }

  const hoverFilmographyItem = (
    element: HTMLElement,
    credit: PersonFilmographyItem,
  ) => {
    keepFilmographyPreviewOpen()
    if (!filmographyPreview) {
      showFilmographyPreview(element, credit)
    } else if (
      filmographyPreview.tmdbMovieId !== credit.tmdbMovieId ||
      filmographyPreview.mediaType !== credit.mediaType
    ) {
      previewTimerRef.current = window.setTimeout(() => {
        showFilmographyPreview(element, credit)
      }, 240)
    }
  }

  const scheduleFilmographyPreviewClose = () => {
    keepFilmographyPreviewOpen()
    previewTimerRef.current = window.setTimeout(() => {
      setFilmographyPreview(null)
      previewTimerRef.current = null
    }, 240)
  }

  const keepFilmographyPreviewOpen = () => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current)
      previewTimerRef.current = null
    }
  }

  const previewWorkId = filmographyPreview?.tmdbMovieId
  const previewMediaType = filmographyPreview?.mediaType
  const previewNeedsDetails = filmographyPreview !== null && (
    !filmographyPreview.overview || filmographyPreview.genres.length === 0
  )

  const filmographyDetailOpen = filmographyDetail !== null
  const detailMediaType = filmographyDetail?.work.mediaType
  const detailWorkId = filmographyDetail?.work.tmdbMovieId
  const detailNeedsData = filmographyDetail !== null && (
    !filmographyDetail.work.overview || filmographyDetail.work.genres.length === 0
  )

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
    const timeout = window.setTimeout(() => {
      loadFilmographyWork(previewMediaType, previewWorkId, controller.signal)
        .then((work) => {
          if (controller.signal.aborted) return
          setFilmographyPreview((preview) => {
            if (preview?.tmdbMovieId !== work.tmdbMovieId || preview.mediaType !== work.mediaType) {
              return preview
            }
            return {
              ...preview,
              genres: preview.genres.length > 0 ? preview.genres : work.genres,
              overview: preview.overview || work.overview || '',
              poster: preview.poster ?? work.posterUrl,
              rating: preview.rating ?? work.voteAverage,
              year: preview.year ?? work.releaseYear,
            }
          })
        })
        .catch(() => {
          // Keep the filmography row's data when additional details are unavailable.
        })
    }, 500)
    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [previewMediaType, previewNeedsDetails, previewWorkId])

  useEffect(() => {
    const controller = new AbortController()
    setIsLoading(true)
    setError('')
    loadMovies('', 'all', { genre: '', sort: 'title_asc' }, controller.signal)
      .then(items => { if (!controller.signal.aborted) setKnownMovies(items) })
      .catch(() => { if (!controller.signal.aborted) setError('Не удалось загрузить библиотеку.') })
      .finally(() => { if (!controller.signal.aborted) setIsLoading(false) })
    return () => controller.abort()
  }, [catalogRevision])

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
    const controller = new AbortController()
    loadDownloadRequests(controller.signal)
      .then((requests) => {
        setRequestedMovieIds(
          new Set(requests.map((request) => request.tmdbMovieId)),
        )
      })
      .catch((requestError: unknown) => {
        if (requestError instanceof DOMException && requestError.name === 'AbortError') {
          return
        }
        setError('Не удалось загрузить запросы на загрузку.')
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!recommendationJobId) return
    let isActive = true

    const poll = async () => {
      try {
        const job = await loadRecommendationJob(recommendationJobId)
        if (!isActive) return
        setRecommendationLogs(job.logs)
        if (job.status === 'completed' && job.result) {
          setRecommendationResult(job.result)
          setIsRecommending(false)
          setIsStoppingRecommendation(false)
          setRecommendationJobId(null)
        } else if (job.status === 'failed') {
          setRecommendationError(job.error || 'Подбор завершился с ошибкой')
          setIsRecommending(false)
          setIsStoppingRecommendation(false)
          setRecommendationJobId(null)
        } else if (job.status === 'cancelled') {
          setRecommendationError('Подбор остановлен пользователем.')
          setIsRecommending(false)
          setIsStoppingRecommendation(false)
          setRecommendationJobId(null)
        }
      } catch (requestError) {
        if (!isActive) return
        setRecommendationError(
          requestError instanceof Error
            ? requestError.message
            : 'Не удалось получить состояние подбора',
        )
        setIsRecommending(false)
        setIsStoppingRecommendation(false)
        setRecommendationJobId(null)
      }
    }

    void poll()
    const timer = window.setInterval(() => void poll(), 1000)
    return () => {
      isActive = false
      window.clearInterval(timer)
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
      .then(setPersonDetails)
      .catch((requestError: unknown) => {
        if (requestError instanceof DOMException && requestError.name === 'AbortError') {
          return
        }
        setPersonError('Не удалось загрузить карточку человека.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsPersonLoading(false)
      })

    return () => controller.abort()
  }, [selectedPerson, personLoadAttempt])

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
          setIsRecommendationOpen(false)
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
    isLibraryImportOpen,
    isMenuOpen,
  ])

  const movieDownloadAction = selectedMovieTmdbId === null || selectedMovie?.availability === 'available'
    ? 'hidden'
    : requestingMovieId === null ? 'enabled' : 'disabled'
  const normalizedReferenceSearch = configuratorSearch
    .trim()
    .toLocaleLowerCase('ru')
  const referenceSearchTokens = normalizedReferenceSearch
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  const referenceResults = normalizedReferenceSearch || referenceGenre
    ? knownMovies
      .filter((movie) => {
        const searchable = `${movie.title} ${movie.originalTitle} ${movie.people
          .map((person) => `${person.displayName} ${person.canonicalName}`)
          .join(' ')}`
          .toLocaleLowerCase('ru')
        return referenceSearchTokens.every((token) => searchable.includes(token))
          && (!referenceGenre || movie.genres.includes(referenceGenre))
      })
      .sort((left, right) => compareMovies(left, right, referenceSort))
      .slice(0, 12)
    : []

  const updateSelection = <Relation extends string,>(
    current: ConfiguratorSelection<Relation>[],
    id: string,
    label: string,
    relation: Relation | '',
  ) => {
    if (!relation) return current.filter((item) => item.id !== id)
    const existing = current.some((item) => item.id === id)
    return existing
      ? current.map((item) => item.id === id ? { ...item, relation } : item)
      : [...current, { id, label, relation }]
  }

  const getConfiguratorValues = (step: number): string[] => {
    if (step === 0) return configuratorWish.trim() ? [configuratorWish.trim()] : []
    if (step === 1) {
      return referenceSelections.map((item) =>
        `${item.relation === 'similar' ? 'Похожее на' : 'Не похожее на'}: ${item.label}`,
      )
    }
    if (step === 2) {
      const labels: Record<PreferenceRelation, string> = {
        prefer: 'Желательно',
        require: 'Обязательно',
        exclude: 'Исключить',
      }
      return genreSelections.map((item) => `${labels[item.relation]}: ${item.label}`)
    }
    return [
      configuratorConstraints.yearFrom
        ? `Год выпуска от: ${configuratorConstraints.yearFrom}`
        : '',
      configuratorConstraints.yearTo
        ? `Год выпуска до: ${configuratorConstraints.yearTo}`
        : '',
      configuratorConstraints.maxRuntimeMinutes
        ? `Продолжительность до: ${configuratorConstraints.maxRuntimeMinutes} минут`
        : '',
      configuratorConstraints.country
        ? `Страна: ${configuratorConstraints.country}`
        : '',
      configuratorConstraints.certification
        ? `Возрастной рейтинг: ${configuratorConstraints.certification}`
        : '',
      configuratorConstraints.language
        ? `Язык: ${configuratorConstraints.language}`
        : '',
    ].filter(Boolean)
  }

  const clearConfiguratorCard = (step: number) => {
    if (step === 0) setConfiguratorWish('')
    if (step === 1) setReferenceSelections([])
    if (step === 2) setGenreSelections([])
    if (step === 3) {
      setConfiguratorConstraints({
        yearFrom: '',
        yearTo: '',
        maxRuntimeMinutes: '',
        country: '',
        certification: '',
        language: '',
      })
    }
  }

  const finishConfiguratorCard = () => {
    setConfiguratorNotice('')
    setConfiguratorSearch('')
    if (isEditingConfiguratorStep) {
      setIsEditingConfiguratorStep(false)
      setIsConfiguratorSummary(true)
      return
    }
    if (configuratorStep === configuratorCards.length - 1) {
      setIsConfiguratorSummary(true)
      return
    }
    setConfiguratorStep((currentStep) => currentStep + 1)
  }

  const skipConfiguratorCard = () => {
    clearConfiguratorCard(configuratorStep)
    finishConfiguratorCard()
  }

  const editConfiguratorCard = (step: number) => {
    setConfiguratorStep(step)
    setIsEditingConfiguratorStep(true)
    setIsConfiguratorSummary(false)
    setConfiguratorNotice('')
    setConfiguratorSearch('')
  }

  const submitRecommendationRequest = async () => {
    setIsRecommending(true)
    setIsStoppingRecommendation(false)
    setRecommendationError('')
    setConfiguratorNotice('')
    setRecommendationLogs([])
    try {
      const answers = configuratorCards.map((card, index) => {
        const values = getConfiguratorValues(index)
        return {
          cardId: card.id,
          title: card.title,
          values,
          skipped: values.length === 0,
        }
      })
      const references = referenceSelections.flatMap((selection) => {
        const movie = knownMovies.find((item) => String(item.id) === selection.id)
        return movie?.tmdbId ? [{ tmdbId: movie.tmdbId, relation: selection.relation }] : []
      })
      const job = await startRecommendationJob(answers, recommendationCount, references)
      setRecommendationJobId(job.jobId)
      setRecommendationLogs(job.logs)
    } catch (requestError) {
      setRecommendationError(
        requestError instanceof Error
          ? requestError.message
          : 'Не удалось подобрать фильмы',
      )
      setIsRecommending(false)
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

  const submitDownloadRequest = async (tmdbMovieId: number) => {
    if (requestingMovieId !== null) {
      return
    }
    setRequestingMovieId(tmdbMovieId)
    setFailedDownloadMovieId(null)
    try {
      const [result] = await requestMoviesByTmdb([tmdbMovieId])
      setRequestedMovieIds((currentIds) => {
        const nextIds = new Set(currentIds)
        nextIds.add(result.downloadRequest.tmdbMovieId)
        return nextIds
      })
    } catch {
      setFailedDownloadMovieId(tmdbMovieId)
    } finally {
      setRequestingMovieId(null)
    }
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

      {isMediaSettingsOpen && (
        <div className="settings-overlay" role="dialog" aria-modal="true" aria-labelledby="media-settings-title"
          onClick={() => setIsMediaSettingsOpen(false)}>
          <section className="settings-modal" onClick={(event) => event.stopPropagation()}>
            <button type="button" className="movie-modal-close" aria-label="Закрыть настройки медиатеки"
              onClick={() => setIsMediaSettingsOpen(false)}>×</button>
            <h2 id="media-settings-title">Синхронизация медиатеки</h2>
            <div className="media-sync-settings">
              <p>{mediaRoot || 'Папка медиатеки не подключена'}</p>
              <button type="button" className="library-import-button" disabled={isMediaSettingsBusy} onClick={() => openMediaPicker('root')}>
                {mediaRoot ? 'Сменить папку' : 'Подключить папку'}
              </button>
              {mediaRoot && (
                <>
                  <button type="button" disabled={isMediaSettingsBusy} onClick={() => void saveMediaSettings('', [])}>Отключить папку</button>
                  <button type="button" disabled={isMediaSettingsBusy} onClick={() => openMediaPicker('exclude')}>Добавить исключение</button>
                  {mediaExclusions.map((path) => (
                    <div className="media-folder-exclusion" key={path}>
                      <span>{path}</span>
                      <button type="button" disabled={isMediaSettingsBusy} aria-label={`Вернуть папку в обход: ${path}`}
                        onClick={() => void saveMediaSettings(mediaRoot, mediaExclusions.filter((item) => item !== path))}>Убрать исключение</button>
                    </div>
                  ))}
                </>
              )}
              <span role="status">{mediaSettingsMessage}</span>
              <button type="button" className="library-import-button" disabled={!mediaRoot || isMediaSettingsBusy || isMediaSyncing}
                onClick={() => { setIsMediaSettingsOpen(false); void syncMedia() }}>Запустить синхронизацию</button>
            </div>
          </section>
        </div>
      )}

      {mediaPicker && (
        <dialog className="media-folder-picker" aria-labelledby="media-picker-title"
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
            {mediaSettingsMessage && <p role="status">{mediaSettingsMessage}</p>}
          </div>
          <div className="configurator-actions">
            <button type="button" className="configurator-secondary" disabled={isMediaSettingsBusy}
              onClick={() => setMediaPicker(null)}>Отмена</button>
            <button type="button" className="configurator-primary"
              disabled={isMediaSettingsBusy || !mediaFolders?.path || (mediaPicker === 'exclude' && mediaFolders.path === mediaRoot)}
              onClick={() => {
                const path = mediaFolders?.path
                if (!path) return
                if (mediaPicker === 'root') void saveMediaSettings(path, path === mediaRoot ? mediaExclusions : [])
                else void saveMediaSettings(mediaRoot, [...new Set([...mediaExclusions, path])])
              }}>{mediaPicker === 'root' ? 'Выбрать папку' : 'Исключить папку'}</button>
          </div>
        </dialog>
      )}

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
            <button type="button" className="library-import-button" disabled={isMediaSyncing} onClick={() => void openMediaSettings()}>
              {isMediaSyncing ? 'Синхронизация…' : 'Синхронизация медиатеки'}
            </button>
            <button
              className="add-button"
              onClick={() => {
                if (isRecommending) {
                  setIsConfiguratorSummary(true)
                } else if (!recommendationResult) {
                  setRecommendationError('')
                  setRecommendationLogs([])
                  setConfiguratorStep(0)
                  setIsConfiguratorSummary(false)
                }
                setIsRecommendationOpen(true)
              }}
            >
              Подобрать фильмы
            </button>
          </div>
          {mediaSyncMessage && <p className="media-sync-message" role="status">{mediaSyncMessage}</p>}
          {(isMediaSyncing || mediaSyncLogs.length > 0) && (
            <section className="media-sync-message" aria-label="Ход синхронизации">
              <label htmlFor="media-sync-progress">Ход синхронизации: {isMediaSyncing && mediaSyncProgress === 0 ? 'обход папок' : `${mediaSyncProgress.toLocaleString('ru-RU')}%`}</label>
              <progress id="media-sync-progress" max={100} value={isMediaSyncing && mediaSyncProgress === 0 ? undefined : mediaSyncProgress} style={{ width: '100%' }} />
              {isMediaSyncing && mediaSyncLogs.length > 0 && (
                <p>{mediaSyncLogs.at(-1)?.replace(/^\[\d+(?:\.\d+)?%\]\s*/, '')}</p>
              )}
              <details open>
                <summary>Журнал выполнения</summary>
                <ol ref={mediaSyncLogList} style={{ maxHeight: '16rem', overflowY: 'auto' }} onScroll={(event) => {
                  const list = event.currentTarget
                  followMediaSyncLogs.current = list.scrollHeight - list.scrollTop - list.clientHeight < 12
                }}>
                  {mediaSyncLogs.map((line, index) => <li key={index}>{line}</li>)}
                </ol>
              </details>
            </section>
          )}
          {mediaPending.length > 0 && (
            <details className="media-sync-message">
              <summary>Требуют проверки: {mediaPending.length}</summary>
              <ul>{mediaPending.map((name, index) => <li key={`${name}-${index}`}>{name}</li>)}</ul>
            </details>
          )}
        </section>

        <section className="content-section">
          <div className="section-heading">
            <div>
              <h2>Моя библиотека</h2>

              {!isLoading && <p aria-live="polite">Найдено: {movies.length} из {knownMovies.length}</p>}
            </div>
          </div>
          <CatalogControls f={filters} change={(next) => { setWatchNotice(null); setFilters(next) }}
            genres={knownGenres} search={search}
            setSearch={(next) => { setWatchNotice(null); setSearch(next) }} sort={sort} setSort={setSort} />

          <div className="catalog-watch-notice" role="status">
            {watchNotice && filters.watch && watchNotice.watched !== (filters.watch === 'yes')
              ? `«${watchNotice.title}» теперь в статусе «${watchLabels[watchNotice.watched ? 'yes' : 'no']}» и скрыт фильтром просмотра.`
              : null}
          </div>

          {error && <div className="library-message error-message">{error}</div>}

          {isLoading && (
            <div className="library-message">Загрузка библиотеки…</div>
          )}

          {!isLoading && !error && movies.length === 0 && (
            <div className="library-message">Фильмы не найдены.</div>
          )}

          <div className="movie-grid">
            {movies.map((movie) => (
              <article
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
                    <span className={'disk-' + movie.availability} title={availabilityDescriptions[movie.availability]}>
                      <CatalogIcon name="film"/>{availabilityLabels[movie.availability]}
                    </span>
                    <span className={movie.hasPersonalMarks ? 'personal-marks-present' : undefined} title={marksDescription}>
                      <CatalogIcon name={movie.hasPersonalMarks ? 'marked' : 'empty'}/>{marksLabels[movie.hasPersonalMarks ? 'yes' : 'no']}
                    </span>
                  </div>
                  <div className="catalog-actions">
                  <button type="button" className={movie.watched ? 'watch-status-button' : 'watch-status-button watch-wanted'}
                    aria-label={`${movie.title}: ${movie.watched ? 'отметить «Хочу посмотреть»' : 'отметить «Посмотрел»'}`}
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
                    <span>{changingWatchId === movie.id ? 'Сохраняем…' : watchLabels[movie.watched ? 'yes' : 'no']}</span>
                  </button>
                    <CatalogMenu label={'Действия: '+movie.title} value="⋮">{close =>
                      <button className="catalog-delete" disabled={changingWatchId !== null} onClick={async () => {
                        close()
                        if (!window.confirm('Удалить «'+movie.title+'» из личной библиотеки? Просмотр, оценка, теги и комментарий будут удалены. Файлы на диске сохранятся.')) return
                        try {
                          const response = await fetch('/api/movies/'+movie.id+'/library-entry', {method:'DELETE'})
                          if (!response.ok) throw new Error()
                          setKnownMovies(items => items.filter(item => item.id !== movie.id))
                          setCatalogRevision(revision => revision+1)
                        } catch { setError('Не удалось удалить фильм из личной библиотеки.') }
                      }}><CatalogIcon name="trash"/>Удалить из каталога</button>}</CatalogMenu>
                  </div>
                </div>
              </article>
            ))}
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
          onClick={() => setIsRecommendationOpen(false)}
        >
          <section
            className={`recommendation-modal ${
              recommendationResult ? 'has-results' : ''
            }`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="recommendation-title"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="movie-modal-close"
              onClick={() => setIsRecommendationOpen(false)}
              aria-label="Закрыть подбор фильмов"
            >
              ×
            </button>

            <header className="recommendation-header">
              <span className="eyebrow">ИНТЕЛЛЕКТУАЛЬНЫЙ ПОДБОР</span>
              <h2 id="recommendation-title">
                {recommendationResult
                  ? 'Рекомендации'
                  : isConfiguratorSummary
                    ? 'Сводка запроса'
                    : 'Подбор фильмов'}
              </h2>
              {!recommendationResult && (
                <p>
                  {isConfiguratorSummary
                    ? 'Проверьте ответы и при необходимости вернитесь к нужной карточке.'
                    : `Карточка ${configuratorStep + 1} из ${configuratorCards.length}`}
                </p>
              )}
            </header>

            {recommendationResult ? (
              <RecommendationResults
                key={recommendationResult.sessionId}
                result={recommendationResult}
                requestedCount={recommendationCount}
                knownMovies={knownMovies}
                onBack={() => setRecommendationResult(null)}
                onDelivered={(ids) => setRequestedMovieIds((current) => new Set([...current, ...ids]))}
              />
            ) : isConfiguratorSummary ? (
              <section className="configurator-summary">
                {configuratorCards.map((card, index) => {
                  const values = getConfiguratorValues(index)
                  return (
                  <article key={card.id}>
                    <div>
                      <span>{index + 1}. {card.title}</span>
                      <strong>{card.question}</strong>
                      <small>
                        {values.length > 0 ? values.join(' · ') : 'Пропущено'}
                      </small>
                    </div>
                    <button
                      type="button"
                      disabled={isRecommending}
                      onClick={() => editConfiguratorCard(index)}
                    >
                      Изменить
                    </button>
                  </article>
                  )
                })}

                {configuratorNotice && (
                  <p className="configurator-notice">{configuratorNotice}</p>
                )}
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

                <label className="recommendation-count">
                  <span>Количество фильмов</span>
                  <select
                    value={recommendationCount}
                    disabled={isRecommending}
                    onChange={(event) =>
                      setRecommendationCount(Number(event.target.value))
                    }
                  >
                    {[3, 5, 7, 10].map((count) => (
                      <option value={count} key={count}>{count}</option>
                    ))}
                  </select>
                </label>

                <div className="configurator-actions">
                  <button
                    type="button"
                    className="configurator-secondary"
                    disabled={isRecommending}
                    onClick={() => {
                      configuratorCards.forEach((_card, index) =>
                        clearConfiguratorCard(index),
                      )
                      setConfiguratorStep(0)
                      setIsConfiguratorSummary(false)
                      setConfiguratorNotice('')
                      setRecommendationError('')
                      setRecommendationLogs([])
                    }}
                  >
                    Пройти заново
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
                    >
                      Подобрать
                    </button>
                  )}
                </div>
              </section>
            ) : (
              <section className="configurator-card">
                <div className="configurator-progress" aria-hidden="true">
                  <span
                    style={{
                      width: `${((configuratorStep + 1) / configuratorCards.length) * 100}%`,
                    }}
                  />
                </div>

                <div className="configurator-card-heading">
                  <span>{configuratorCards[configuratorStep].title}</span>
                  <h3>{configuratorCards[configuratorStep].question}</h3>
                </div>

                {configuratorStep === 0 && (
                  <label className="configurator-wish">
                    <span>Опишите пожелание своими словами</span>
                    <textarea
                      rows={7}
                      maxLength={4000}
                      value={configuratorWish}
                      onChange={(event) => setConfiguratorWish(event.target.value)}
                      placeholder="Например: хочу напряжённый фильм на вечер, но без тяжёлого финала. Смотреть будем вдвоём, времени около двух часов."
                    />
                  </label>
                )}

                {configuratorStep === 1 && (
                  <div className="configurator-selector">
                    <div className="configurator-library-controls">
                      <input
                        type="search"
                        value={configuratorSearch}
                        onChange={(event) => setConfiguratorSearch(event.target.value)}
                        placeholder="Название фильма"
                        aria-label="Поиск фильма-ориентира"
                      />
                      <select
                        value={referenceGenre}
                        onChange={(event) => setReferenceGenre(event.target.value)}
                        aria-label="Фильтр фильмов-ориентиров по жанру"
                      >
                        <option value="">Все жанры</option>
                        {knownGenres.map((item) => (
                          <option value={item} key={item}>{item}</option>
                        ))}
                      </select>
                      <CatalogSortMenu sort={referenceSort} change={setReferenceSort} />
                    </div>
                    {!normalizedReferenceSearch && !referenceGenre && (
                      <p className="configurator-search-hint">
                        Начните вводить название — результаты появятся здесь.
                      </p>
                    )}
                    {(normalizedReferenceSearch || referenceGenre) && referenceResults.length === 0 && (
                      <p className="configurator-search-hint">Фильмы не найдены.</p>
                    )}
                    <div className="configurator-choice-list configurator-movie-results">
                      {referenceResults.map((movie) => {
                          const selected = referenceSelections.find(
                            (item) => item.id === String(movie.id),
                          )
                          return (
                            <label key={movie.id}>
                              {movie.poster ? (
                                <img src={movie.poster} alt="" />
                              ) : (
                                <span className="configurator-poster-fallback">Нет постера</span>
                              )}
                              <span>
                                <strong>{movie.title}</strong>
                                {movie.originalTitle !== movie.title && (
                                  <small>{movie.originalTitle}</small>
                                )}
                                <small>{movie.year} · {movie.genre}</small>
                              </span>
                              <select
                                value={selected?.relation ?? ''}
                                onChange={(event) =>
                                  setReferenceSelections((current) =>
                                    updateSelection(
                                      current,
                                      String(movie.id),
                                      `${movie.title} (${movie.year})`,
                                      event.target.value as ReferenceRelation | '',
                                    ),
                                  )
                                }
                              >
                                <option value="">Не учитывать</option>
                                <option value="similar">Похожее</option>
                                <option value="avoid">Не похожее</option>
                              </select>
                            </label>
                          )
                        })}
                    </div>
                    {referenceSelections.length > 0 && (
                      <div className="configurator-selected-items">
                        <strong>Выбрано</strong>
                        {referenceSelections.map((item) => (
                          <button
                            type="button"
                            key={item.id}
                            onClick={() => setReferenceSelections((current) =>
                              current.filter((selection) => selection.id !== item.id))}
                          >
                            {item.label} ×
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {configuratorStep === 2 && (
                  <div className="configurator-selector">
                    <div className="configurator-genre-filter">
                      <select
                        value={genreCandidate}
                        onChange={(event) => setGenreCandidate(event.target.value)}
                        aria-label="Выберите жанр"
                      >
                        <option value="">Выберите жанр</option>
                        {knownGenres.map((item) => (
                          <option value={item} key={item}>{item}</option>
                        ))}
                      </select>
                      <select
                        value={genreCandidateRelation}
                        onChange={(event) => setGenreCandidateRelation(
                          event.target.value as PreferenceRelation,
                        )}
                        aria-label="Значение жанра для подбора"
                      >
                        <option value="prefer">Желательно</option>
                        <option value="require">Обязательно</option>
                        <option value="exclude">Исключить</option>
                      </select>
                      <button
                        type="button"
                        disabled={!genreCandidate}
                        onClick={() => {
                          setGenreSelections((current) => updateSelection(
                            current,
                            genreCandidate,
                            genreCandidate,
                            genreCandidateRelation,
                          ))
                          setGenreCandidate('')
                        }}
                      >
                        Добавить
                      </button>
                    </div>
                    <div className="configurator-choice-list">
                      {genreSelections.map((item) => (
                        <label key={item.id}>
                          <strong>{item.label}</strong>
                          <select
                            value={item.relation}
                            onChange={(event) => setGenreSelections((current) =>
                              updateSelection(
                                current,
                                item.id,
                                item.label,
                                event.target.value as PreferenceRelation | '',
                              ))}
                          >
                            <option value="prefer">Желательно</option>
                            <option value="require">Обязательно</option>
                            <option value="exclude">Исключить</option>
                            <option value="">Удалить</option>
                          </select>
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                {configuratorStep === 3 && (
                  <div className="configurator-constraints">
                    <label>
                      <span>Год выпуска от</span>
                      <input
                        type="number"
                        min="1888"
                        max="2200"
                        value={configuratorConstraints.yearFrom}
                        onChange={(event) => setConfiguratorConstraints(
                          (current) => ({ ...current, yearFrom: event.target.value }),
                        )}
                      />
                    </label>
                    <label>
                      <span>Год выпуска до</span>
                      <input
                        type="number"
                        min="1888"
                        max="2200"
                        value={configuratorConstraints.yearTo}
                        onChange={(event) => setConfiguratorConstraints(
                          (current) => ({ ...current, yearTo: event.target.value }),
                        )}
                      />
                    </label>
                    <label>
                      <span>Не дольше, минут</span>
                      <input
                        type="number"
                        min="1"
                        max="1000"
                        value={configuratorConstraints.maxRuntimeMinutes}
                        onChange={(event) => setConfiguratorConstraints(
                          (current) => ({
                            ...current,
                            maxRuntimeMinutes: event.target.value,
                          }),
                        )}
                      />
                    </label>
                    {[
                      ['country', 'Страна'],
                      ['certification', 'Возрастной рейтинг'],
                      ['language', 'Язык'],
                    ].map(([field, label]) => (
                      <label key={field}>
                        <span>{label}</span>
                        <input
                          type="text"
                          value={configuratorConstraints[
                            field as 'country' | 'certification' | 'language'
                          ]}
                          onChange={(event) => setConfiguratorConstraints(
                            (current) => ({
                              ...current,
                              [field]: event.target.value,
                            }),
                          )}
                        />
                      </label>
                    ))}
                  </div>
                )}

                <div className="configurator-actions">
                  <button
                    type="button"
                    className="configurator-secondary"
                    disabled={!isEditingConfiguratorStep && configuratorStep === 0}
                    onClick={() => {
                      if (isEditingConfiguratorStep) {
                        setIsEditingConfiguratorStep(false)
                        setIsConfiguratorSummary(true)
                      } else {
                        setConfiguratorStep((currentStep) => currentStep - 1)
                      }
                    }}
                  >
                    {isEditingConfiguratorStep ? 'К сводке' : 'Назад'}
                  </button>
                  <button
                    type="button"
                    className="configurator-secondary"
                    onClick={skipConfiguratorCard}
                  >
                    Пропустить
                  </button>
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
          hidden={filmographyDetailOpen}
          movie={selectedMovie}
          config={{
            availabilityLabel: selectedMovie.id > 0
              ? availabilityLabels[selectedMovie.availability]
              : null,
            showPersonalImpressions: selectedMovie.inLibrary,
            requestDownload: movieDownloadAction,
          }}
          actions={{
            onClose: closeMovie,
            onEnlargePoster: (src, alt) => setEnlargedImage({ src, alt }),
            onOpenPerson: openPerson,
            onRequestDownload: submitDownloadRequest,
          }}
          closeButtonRef={movieCloseButtonRef}
          downloadPending={selectedMovieTmdbId !== null && requestingMovieId === selectedMovieTmdbId}
          downloadFailed={selectedMovieTmdbId !== null && failedDownloadMovieId === selectedMovieTmdbId}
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
              className="movie-modal-close"
              onClick={closePerson}
              aria-label="Закрыть карточку"
            >
              ×
            </button>

            {isPersonLoading && (
              <p className="person-modal-message">Загружаем карточку…</p>
            )}

            {personError && (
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
                      onFocusRow={(row, credit) => {
                        if (!filmographyReturnRef.current) showFilmographyPreview(row, credit)
                      }}
                      onLeaveRow={scheduleFilmographyPreviewClose}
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
          actions={{
            onClose: () => setFilmographyDetail(null),
            onEnlargePoster: (src, alt) => setEnlargedImage({ src, alt }),
          }}
        />
      )}

      {!filmographyDetailOpen && filmographyPreview && (
        <div
          className="filmography-movie-preview"
          style={{
            top: filmographyPreview.top,
            bottom: filmographyPreview.bottom,
            maxHeight: filmographyPreview.maxHeight,
            left: filmographyPreview.left,
            width: filmographyPreview.width,
          }}
          onMouseEnter={keepFilmographyPreviewOpen}
          onMouseLeave={scheduleFilmographyPreviewClose}
          onFocus={keepFilmographyPreviewOpen}
          onBlur={scheduleFilmographyPreviewClose}
        >
          {filmographyPreview.poster ? (
            <button
              type="button"
              className="image-zoom-button filmography-preview-image-button"
              onClick={() =>
                setEnlargedImage({
                  src: filmographyPreview.poster as string,
                  alt: filmographyPreview.title,
                })
              }
              aria-label={`Увеличить постер фильма ${filmographyPreview.title}`}
            >
              <img
                className="filmography-preview-poster"
                src={filmographyPreview.poster}
                alt={filmographyPreview.title}
              />
            </button>
          ) : (
            <span className="filmography-preview-poster filmography-preview-poster-fallback">
              Нет постера
            </span>
          )}
          <span className="filmography-preview-body">
            <strong>{filmographyPreview.title}</strong>
            {filmographyPreview.originalTitle !== filmographyPreview.title && (
              <small>{filmographyPreview.originalTitle}</small>
            )}
            <span className="filmography-preview-meta">
              {filmographyPreview.year || 'Год неизвестен'}
              {filmographyPreview.genres.length > 0 &&
                ` · ${filmographyPreview.genres.join(', ')}`}
            </span>
            <span className="filmography-preview-ratings">
              {filmographyPreview.rating !== null && (
                <em>TMDB {filmographyPreview.rating.toFixed(1)}</em>
              )}
            </span>
            <span className="filmography-preview-overview">
              {filmographyPreview.overview ||
                'Описание отсутствует.'}
            </span>
            <span className="filmography-preview-footer">
              <span
                className={
                  filmographyPreview.inLibrary
                    ? 'filmography-preview-source is-local'
                    : 'filmography-preview-source'
                }
              >
                {filmographyPreview.inLibrary
                  ? 'В моей библиотеке'
                  : 'Данные TMDB'}
              </span>
              {(filmographyPreview.availability === 'missing' || filmographyPreview.availability === null) &&
                (filmographyPreview.mediaType === 'tv' || !requestedMovieIds.has(filmographyPreview.tmdbMovieId)) && (
                <button
                  type="button"
                  className="movie-download-button"
                  disabled
                >
                  Запросить загрузку
                </button>
              )}
              {filmographyPreview.mediaType === 'movie' && requestedMovieIds.has(filmographyPreview.tmdbMovieId) && (
                <span className="movie-download-requested">
                  Запрос отправлен
                </span>
              )}
              {filmographyPreview.availability === 'downloading' && (
                <span className="filmography-preview-downloading">
                  Скачивается
                </span>
              )}
            </span>
          </span>
        </div>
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

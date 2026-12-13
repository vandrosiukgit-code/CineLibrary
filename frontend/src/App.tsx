
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import { EnlargedPoster, PosterButton, type ImagePreview } from './components/Poster'
import { generateUUID } from './utils/generateUUID'
import {
  CatalogControls, CatalogIcon, CatalogMenu,
} from './components/CatalogControls'
import {
  availabilityDescriptions, availabilityLabels, catalogAvailability, collectGenreOptions,
  compareMovies, initialFilters, marksDescription,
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
  requestMoviesByTmdb,
  reviewDownload,
  saveUserData,
  type MovieView,
  type DownloadReviewDecision,
  type DownloadReviewItem,
  type TasteTagDefinition,
} from './data/movieApi'
import type {
  MovieCredit,
  MovieUserDataUpdate,
  AvailabilityStatus,
} from './data/movieCatalog'
import {
  loadFilmographyWork,
  loadPerson,
  resolveMoviePerson,
  type PersonFilmographyItem,
  type PersonRecord,
} from './data/personApi'
import {
  cancelRecommendationJob,
  loadRecommendationJob,
  loadRecommendationConstraintTags,
  RecommendationApiError,
  startRecommendationJob,
  type RecommendationTagDictionary,
  type RecommendationJobLog,
  type RecommendationPresetSnapshot,
  type ConfiguratorRecommendationRequestV3,
  type ConfiguratorPresetSettings,
  type MoodSelections,
  type SessionMoodScale,
  type RecommendationExperience,
  type RecommendationResponse,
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
import { RecommendationPresets, type PresetOption } from './components/RecommendationPresets'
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

const recommendationExperiences: Record<RecommendationExperience, string> = {
  relax: 'Расслабиться', cheer_up: 'Поднять настроение', comfort: 'Ощутить уют',
  escape: 'Отвлечься от реальности', immerse: 'Погрузиться в другой мир',
  adventure: 'Пережить приключение', surprise: 'Удивиться', tension: 'Испытать напряжение',
  think: 'Поразмышлять', inspire: 'Вдохновиться', move: 'Тронуться до слёз',
  aesthetic: 'Получить эстетическое удовольствие',
}
const moodTagGroups = new Set(['mood', 'emotion', 'humor', 'ending'])
const isMoodTag = (id: string) => moodTagGroups.has(id.split('.')[0])
const moodScales = [
  { key: 'emotionalLoad', label: 'Эмоциональная нагрузка', min: 'Лёгкая', max: 'Интенсивная' },
  { key: 'intellectualLoad', label: 'Интеллектуальная нагрузка', min: 'Отдых', max: 'Сложное осмысление' },
  { key: 'humorAmount', label: 'Количество юмора', min: 'Без юмора', max: 'Много юмора' },
  { key: 'optimism', label: 'Оптимизм', min: 'Пессимизм', max: 'Жизнеутверждающий тон' },
] as const
const moodGroups: { key: keyof MoodSelections; label: string; options: string[] }[] = [
  { key: 'impressions', label: 'Желаемые впечатления', options: ['Расслабиться', 'Отвлечься', 'Посмеяться', 'Вдохновиться', 'Растрогаться', 'Удивиться', 'Поразмышлять', 'Ощутить восхищение', 'Испытать волнение', 'Эстетическое удовольствие'] },
  { key: 'atmosphere', label: 'Атмосфера', options: ['Тёплая', 'Уютная', 'Светлая', 'Романтическая', 'Мечтательная', 'Сказочная', 'Ностальгическая', 'Меланхоличная', 'Загадочная', 'Мрачная'] },
  { key: 'humor', label: 'Характер юмора', options: ['Добрый', 'Тонкий', 'Интеллектуальный', 'Ироничный', 'Сатирический', 'Абсурдный', 'Саркастический', 'Чёрный', 'Невозмутимый', 'Эксцентричный'] },
  { key: 'aftertaste', label: 'Эмоциональное послевкусие', options: ['Радость', 'Душевное тепло', 'Надежда', 'Вдохновение', 'Умиротворение', 'Восхищение', 'Светлая грусть', 'Катарсис', 'Приятное удивление', 'Повод для размышлений'] },
  { key: 'unwanted', label: 'Нежелательные переживания', options: ['Безысходность', 'Подавленность', 'Страх', 'Тревога', 'Отвращение', 'Эмоциональное истощение', 'Чувство несправедливости', 'Раздражение', 'Ощущение одиночества', 'Тягостное послевкусие'] },
]
const sessionMoodScale = { 1: 0, 2: 3, 3: 5, 4: 8, 5: 10 } as const
const emptyMood: ConfiguratorRecommendationRequestV3['emotional'] = {
  wish: '', experiences: [], tagIds: [], emotionalLoad: null, intellectualLoad: null,
  aftertaste: '', avoid: '', humorAmount: null, optimism: null,
  selections: { impressions: [], atmosphere: [], humor: [], aftertaste: [], unwanted: [] },
}

function presetMood(preset: Extract<ConfiguratorPresetSettings, { kind: 'emotional' }>) {
  if ('scaleVersion' in preset) return { ...emptyMood, ...preset.settings }
  const { emotionalLoad, intellectualLoad, ...settings } = preset.settings
  return {
    ...emptyMood, ...settings,
    emotionalLoad: emotionalLoad === null ? null : sessionMoodScale[emotionalLoad],
    intellectualLoad: intellectualLoad === null ? null : sessionMoodScale[intellectualLoad],
  }
}

function builtinMoodPreset(id: string, name: string, selections: Partial<MoodSelections>,
  [emotionalLoad, intellectualLoad, humorAmount, optimism]: [SessionMoodScale, SessionMoodScale, SessionMoodScale, SessionMoodScale],
): PresetOption {
  return { id, name, origin: 'builtin', version: 1, preset: { kind: 'emotional', scaleVersion: 3, settings: {
    ...emptyMood, selections: { ...emptyMood.selections, ...selections },
    emotionalLoad, intellectualLoad, humorAmount, optimism,
  } } }
}

const builtinMoodPresets = [
  builtinMoodPreset('mood-kind-smart', 'Умное и доброе кино', {
    impressions: ['Расслабиться', 'Поразмышлять'], atmosphere: ['Тёплая', 'Светлая'],
    humor: ['Тонкий', 'Интеллектуальный'], aftertaste: ['Душевное тепло', 'Надежда'],
    unwanted: ['Безысходность', 'Тягостное послевкусие'],
  }, [3, 8, 6, 9]),
  builtinMoodPreset('mood-cozy-evening', 'Уютный вечер', {
    impressions: ['Расслабиться'], atmosphere: ['Тёплая', 'Уютная'], humor: ['Добрый'], aftertaste: ['Умиротворение'],
  }, [2, 3, 5, 8]),
  builtinMoodPreset('mood-laughter', 'Хочу посмеяться', {
    impressions: ['Посмеяться'], humor: ['Добрый', 'Ироничный'], aftertaste: ['Радость'],
  }, [2, 4, 10, 8]),
  builtinMoodPreset('mood-philosophical-evening', 'Философский вечер', {
    impressions: ['Поразмышлять'], atmosphere: ['Меланхоличная'], aftertaste: ['Катарсис'],
  }, [6, 10, 2, 5]),
]

const neutralTechnical: ConfiguratorRecommendationRequestV3['technical'] = {
  usePersonalPreferences: false, useLibraryDnaProfile: false,
  constraints: {
    tagIds: [], note: '', category: null, yearFrom: null, yearTo: null,
    country: null, originalLanguage: null, ageRating: null, minTmdbRating: null,
    allowPreviouslyWatched: false,
  },
  references: [],
  genres: { required: [], preferred: [], excluded: [] },
  acknowledgedUnverifiedTags: [],
}

function projectLegacyPreset(source: RecommendationPresetSnapshot): PresetOption {
  const { id, name, constraints } = source
  return {
    id, name, origin: 'builtin', version: 1,
    preset: { kind: 'emotional', scaleVersion: 3,
      settings: { ...emptyMood, tagIds: constraints.tagIds.filter(isMoodTag) } },
  }
}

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
    status: MediaSyncStatus | 'all'
    revision: number
    movies: MovieView[] | null
  } | null>(null)
  const [changingWatchId, setChangingWatchId] = useState<number | null>(null)
  const [watchNotice, setWatchNotice] = useState<MovieView | null>(null)
  const [search, setSearch] = useState('')
  const [searchFields, setSearchFields] = useState({ title: true, people: false })
  const [filters, setFilters] = useState(initialFilters)
  const [sort, setSort] = useState<CatalogSort>(savedSort)
  const { availability } = filters
  const mediaStatus = availability === 'available' || availability === 'downloading'
    ? availability : availability === '' ? 'all' : null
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
    .filter(movie => matchesCatalog(movie, filters, search, knownGenres.keyFor, searchFields))
    .sort((a, b) => compareMovies(a, b, sort)), [catalogMovies, filters, search, searchFields, sort, knownGenres])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const catalogLoading = mediaStatus ? currentMedia === null : isLoading
  const catalogError = mediaStatus
    ? currentMedia?.movies === null ? 'Не удалось загрузить медиатеку.' : ''
    : error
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
  const [enlargedImage, setEnlargedImage] = useState<ImagePreview | null>(null)
  const hoverPosterRef = useRef<HTMLDivElement>(null)
  const closeEnlargedImage = useCallback(() => {
    setEnlargedImage(null)
    if (enlargedImage?.mode === 'modal') enlargedImage.opener?.focus({ preventScroll: true })
  }, [enlargedImage])

  useLayoutEffect(() => {
    const layer = hoverPosterRef.current
    const opener = enlargedImage?.opener
    if (!layer || !opener || enlargedImage.mode !== 'hover') return

    const anchor = opener.getBoundingClientRect()
    layer.style.setProperty('--poster-anchor-x', `${anchor.left + anchor.width / 2}px`)
    layer.style.setProperty('--poster-anchor-y', `${anchor.top + anchor.height / 2}px`)
    const trackPointer = (event: PointerEvent) => {
      const inside = (rect: DOMRect) => event.clientX >= rect.left && event.clientX <= rect.right
        && event.clientY >= rect.top && event.clientY <= rect.bottom
      if (!opener.isConnected || (!inside(layer.getBoundingClientRect()) && !inside(opener.getBoundingClientRect()))) {
        closeEnlargedImage()
      }
    }
    const leaveViewport = (event: PointerEvent) => {
      if (event.relatedTarget === null) closeEnlargedImage()
    }
    window.addEventListener('pointermove', trackPointer)
    window.addEventListener('pointerout', leaveViewport)
    window.addEventListener('scroll', closeEnlargedImage, true)
    window.addEventListener('resize', closeEnlargedImage)
    window.addEventListener('blur', closeEnlargedImage)
    return () => {
      window.removeEventListener('pointermove', trackPointer)
      window.removeEventListener('pointerout', leaveViewport)
      window.removeEventListener('scroll', closeEnlargedImage, true)
      window.removeEventListener('resize', closeEnlargedImage)
      window.removeEventListener('blur', closeEnlargedImage)
    }
  }, [enlargedImage, closeEnlargedImage])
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
  const [mood, setMood] = useState(emptyMood)
  const [appliedMoodPreset, setAppliedMoodPreset] = useState<PresetOption | null>(null)
  const [constraintTags, setConstraintTags] = useState<RecommendationTagDictionary | null>(null)
  const [isConfiguratorSummary, setIsConfiguratorSummary] = useState(false)
  const recommendationOpener = useRef<HTMLButtonElement>(null)
  const recommendationHeading = useRef<HTMLHeadingElement>(null)
  const configuratorHeading = useRef<HTMLHeadingElement>(null)
  const [recommendationCount, setRecommendationCount] = useState(5)
  const [submittedRecommendation, setSubmittedRecommendation] = useState<ConfiguratorRecommendationRequestV3 | null>(null)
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
    setIsPersonLoading(true)
    setPersonError('')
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

  const openPoster = (image: ImagePreview) => {
    clearPreviewTimer()
    setEnlargedImage(current => current && image.mode === 'hover' ? current : image)
  }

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
    if (filmographyPreview?.manual || enlargedImage?.mode === 'modal') return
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
    loadMovies('', 'all', {
      genre: '', sort: 'title_asc', personalLibrary: false,
      availability: mediaStatus === 'all' ? undefined : mediaStatus,
      includeMedia: mediaStatus === 'all',
    }, controller.signal)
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

  useLayoutEffect(() => {
    if (!isRecommendationOpen) return
    const heading = configuratorHeading.current ?? recommendationHeading.current
    heading?.focus({ preventScroll: true })
  }, [isRecommendationOpen, isConfiguratorSummary, recommendationResult])

  useEffect(() => {
    if (!isRecommendationOpen || isConfiguratorSummary || constraintTags) return
    const controller = new AbortController()
    loadRecommendationConstraintTags(controller.signal)
      .then(dictionary => {
        if (!controller.signal.aborted) {
          setConstraintTags(dictionary)
        }
      })
      .catch(() => {
        // Local mood presets and saved tag IDs still work without the dictionary.
      })
    return () => controller.abort()
  }, [isRecommendationOpen, isConfiguratorSummary, constraintTags])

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
    const controller = new AbortController()
    const loadSelectedPerson = async () => {
      let personId = selectedPerson.personId
      if (personId === null) {
        if (selectedMovieId === undefined) throw new Error('Участник не найден в карточке фильма.')
        personId = await resolveMoviePerson(selectedMovieId, selectedPerson.id, controller.signal)
      }
      return loadPerson(personId, controller.signal)
    }
    loadSelectedPerson()
      .then((person) => {
        if (controller.signal.aborted) return
        setPersonDetails((current) => person.filmographyUnavailable && current?.id === person.id
          && !current.filmographyUnavailable ? current : person)
        setPersonError(person.filmographyUnavailable ? 'Не удалось обновить фильмографию.' : '')
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setPersonError(error instanceof Error ? error.message : 'Не удалось загрузить карточку человека.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsPersonLoading(false)
      })

    return () => controller.abort()
  }, [selectedPerson, selectedMovieId, personLoadAttempt, catalogRevision])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (enlargedImage) {
          closeEnlargedImage()
        } else if (isMenuOpen) {
          setIsMenuOpen(false)
          menuToggle.current?.focus()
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
    closeEnlargedImage,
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
  const describeMood = (settings: typeof emptyMood) => [
    settings.wish.trim(),
    ...moodGroups.flatMap(({ key, label }) => settings.selections[key].length
      ? [label + ' — ' + settings.selections[key].join(', ')] : []),
    ...settings.experiences.map(id => recommendationExperiences[id]),
    ...settings.tagIds.map(id => constraintTags?.tags.find(tag => tag.id === id)?.label ?? id),
    ...moodScales.flatMap(({ key, label }) => settings[key] === null ? [] : [label + ' — ' + settings[key]]),
    settings.aftertaste.trim(), settings.avoid.trim(),
  ].filter(Boolean)
  const moodValues = describeMood(mood)
  const canSubmitRecommendation = moodValues.length > 0
  const hasRecommendationDraft = recommendationCount !== 5 || canSubmitRecommendation

  const resetMood = () => {
    setMood(emptyMood)
    setAppliedMoodPreset(null)
  }

  const submitRecommendationRequest = async () => {
    if (isRecommending || recommendationSubmitting.current || !canSubmitRecommendation) return
    recommendationSubmitting.current = true
    setIsConfiguratorSummary(true)
    setIsRecommending(true)
    setIsStoppingRecommendation(false)
    setRecommendationError('')
    setRecommendationLogs([])
    try {
      let snapshot = structuredClone<ConfiguratorRecommendationRequestV3>({
        schemaVersion: 3,
        emotional: mood,
        technical: neutralTechnical,
        limit: recommendationCount,
      })
      const start = (payload: ConfiguratorRecommendationRequestV3) => {
        const serialized = JSON.stringify(payload)
        if (recommendationAttempt.current?.snapshot !== serialized) {
          recommendationAttempt.current = { key: generateUUID(), snapshot: serialized }
        }
        return startRecommendationJob(payload, recommendationAttempt.current.key)
      }
      let job
      try {
        job = await start(snapshot)
      } catch (error) {
        const exclusions = error instanceof RecommendationApiError ? error.unverifiedTextExclusions : undefined
        if (!exclusions?.length) throw error
        const conditions = exclusions.map(({ source, text }) =>
          `${source === 'wish' ? 'Пожелание' : 'Уточнение'} — «${text}»`)
        if (!window.confirm(`Не удалось проверить запреты:\n${conditions.join('\n')}\nПродолжить подбор без этих условий?`)) {
          setIsRecommending(false)
          setIsConfiguratorSummary(false)
          return
        }
        snapshot = { ...snapshot, acknowledgedTextExclusions: exclusions }
        job = await start(snapshot)
      }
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
            ['api', 'Внешние API', 'Google Gemini и TMDB', 'M15 3a6 6 0 0 0-5.6 8.2L3 17.6V21h3.4l1.5-1.5v-2h2v-2l2.1-2.1A6 6 0 1 0 15 3Zm2 4h.01'],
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
              onClick={() => setIsRecommendationOpen(true)}
            >
              {recommendationResult ? 'Открыть рекомендации'
                : isRecommending ? 'Открыть подбор'
                  : hasRecommendationDraft ? 'Продолжить подбор' : 'Подобрать фильмы'}
            </button>
          </div>
        </section>

        <section className="content-section">
          <div className="section-heading">
            <h2 ref={libraryHeading} tabIndex={-1}>Моя библиотека</h2>
            {!catalogLoading && <p aria-live="polite">Найдено: {movies.length} из {catalogMovies.length}</p>}
          </div>
          <CatalogControls key={mediaStatus} f={filters} change={(next) => { setWatchNotice(null); setFilters(next) }}
            genres={knownGenres.options} search={search} searchFields={searchFields} setSearchFields={setSearchFields}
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
                {movie.poster ? (
                  <PosterButton src={movie.poster} title={movie.title} context="catalog"
                    className="movie-poster movie-poster-button" onEnlarge={openPoster}>
                    {movie.tmdbRating !== null && <span className="movie-rating" aria-hidden="true">★ {movie.tmdbRating.toFixed(1)}</span>}
                  </PosterButton>
                ) : (
                  <div className="movie-poster">
                    {movie.tmdbRating !== null && <span className="movie-rating" aria-label={`Рейтинг TMDB ${movie.tmdbRating}`}>★ {movie.tmdbRating.toFixed(1)}</span>}
                  </div>
                )}

                <div className="movie-info">
                  <h3 title={movie.title}>
                    <button type="button" className="movie-title-button" onClick={() => openMovie(movie)}
                      aria-label={`Подробнее о фильме ${movie.title}`}>{movie.title}</button>
                  </h3>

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
                'button, input, select, textarea, summary, a[href], [tabindex]',
              )).filter(element => element.tabIndex >= 0 && !element.matches(':disabled')
                && (element.tagName === 'SUMMARY' || !element.closest('details:not([open])'))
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
                {recommendationResult ? 'Рекомендации' : 'Подбор кино'}
              </h2>
            </header>

            {recommendationResult ? (
              <RecommendationResults
                key={recommendationResult.sessionId}
                result={recommendationResult}
                requestedCount={submittedRecommendation?.limit ?? recommendationCount}
                knownMovies={knownMovies}
                activeDownloadIds={activeDownloadIds}
                onEnlargePoster={openPoster}
                onDownloadsConfirmed={rememberActiveDownloads}
                onBack={() => setRecommendationResult(null)}
              />
            ) : isConfiguratorSummary ? (
              <section className="configurator-page">
                <div className="configurator-content configurator-summary">
                  <h3 ref={configuratorHeading} tabIndex={-1}>Параметры подбора</h3>
                  <article>
                    <div>
                      <strong>Настроение</strong>
                      {moodValues.length > 0
                        ? <ul>{moodValues.map((value, index) => <li key={index}>{value}</li>)}</ul>
                        : <small>Не задано</small>}
                    </div>
                    <button type="button" disabled={isRecommending}
                      onClick={() => setIsConfiguratorSummary(false)} aria-label="Изменить настроение">
                      Изменить
                    </button>
                  </article>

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
                      resetMood()
                      setIsConfiguratorSummary(false)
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
                      Подобрать кино
                    </button>
                  )}
                </div>
              </section>
            ) : (
              <section className="configurator-page">
                <div className="configurator-content configurator-card">
                  <div className="configurator-card-heading">
                    <h3 ref={configuratorHeading} tabIndex={-1}>Что вы хотите почувствовать?</h3>
                  </div>

                  <RecommendationPresets
                    builtins={[...builtinMoodPresets,
                      ...(constraintTags?.builtinPresets?.map(preset => projectLegacyPreset(preset)) ?? [])]}
                    active={appliedMoodPreset}
                    draft={{ kind: 'emotional', scaleVersion: 3, settings: mood }}
                    draftChanged={JSON.stringify(mood) !== JSON.stringify(appliedMoodPreset?.preset.kind === 'emotional'
                      ? presetMood(appliedMoodPreset.preset) : emptyMood)}
                    validationError=""
                    projectLegacy={projectLegacyPreset}
                    describe={preset => preset.kind === 'emotional' ? describeMood(presetMood(preset)) : []}
                    apply={preset => {
                      if (preset.preset.kind !== 'emotional') return
                      setMood(structuredClone(presetMood(preset.preset)))
                      setAppliedMoodPreset(preset)
                    }}
                    setActive={setAppliedMoodPreset}
                    reset={resetMood}
                  >
                    {moodGroups.map(({ key, label, options }) => (
                      <details key={key} className="configurator-mood-group" open={key === 'impressions'} data-negative={key === 'unwanted'}>
                        <summary>
                          {label}
                          {mood.selections[key].length > 0 && (
                            <span className="configurator-mood-selected">{mood.selections[key].join(' · ')}</span>
                          )}
                        </summary>
                        <div className="configurator-mood-experiences" data-negative={key === 'unwanted'}>
                          {options.map(option => (
                            <button key={option} type="button" aria-pressed={mood.selections[key].includes(option)}
                              onClick={() => setMood(current => {
                                const selected = current.selections[key]
                                return { ...current, selections: { ...current.selections, [key]: selected.includes(option)
                                  ? selected.filter(value => value !== option)
                                  : options.filter(value => value === option || selected.includes(value)) } }
                              })}
                            >{option}</button>
                          ))}
                        </div>
                      </details>
                    ))}
                    {(mood.tagIds.length > 0 || mood.experiences.length > 0 || mood.aftertaste || mood.avoid) && (
                      <details className="configurator-mood-group">
                        <summary>Характеристики из старого пресета</summary>
                        <ul>{[...mood.experiences.map(id => recommendationExperiences[id]),
                          ...mood.tagIds.map(id => constraintTags?.tags.find(tag => tag.id === id)?.label ?? id),
                          mood.aftertaste, mood.avoid].filter(Boolean).map((value, index) => <li key={index}>{value}</li>)}</ul>
                        <button type="button" className="configurator-secondary" onClick={() => setMood(current => ({
                          ...current, tagIds: [], experiences: [], aftertaste: '', avoid: '',
                        }))}>Убрать старые характеристики</button>
                      </details>
                    )}
                    <label className="configurator-wish">
                      <span>Дополнительное пожелание</span>
                      <textarea rows={3} maxLength={4000} value={mood.wish}
                        onChange={event => setMood(current => ({ ...current, wish: event.target.value }))} />
                    </label>
                    {moodScales.map(({ key, label, min, max }) => {
                      const value = mood[key]
                      return (
                        <div className="configurator-mood-scale" key={key}>
                          <div className="configurator-mood-scale-heading">
                            <label htmlFor={key}>{label}</label>
                            <span>{value ?? 'Не задано'}</span>
                          </div>
                          <input id={key} type="range" min={0} max={10} step={1} value={value ?? 5}
                            data-unset={value === null}
                            aria-label={label}
                            aria-valuetext={value === null ? 'Не задано' : `${value} из 10`}
                            onChange={event => {
                              const next = event.currentTarget.valueAsNumber as SessionMoodScale
                              setMood(current => ({ ...current, [key]: next }))
                            }}
                            onClick={() => {
                              if (value === null) setMood(current => current[key] === null
                                ? { ...current, [key]: 5 } : current)
                            }} />
                          <div className="configurator-mood-scale-heading">
                            <span>{min}</span><span>{max}</span>
                          </div>
                          <button type="button" className="configurator-secondary" disabled={value === null}
                            aria-label={`Не учитывать: ${label}`}
                            onClick={() => setMood(current => ({ ...current, [key]: null }))}
                          >Не учитывать</button>
                        </div>
                      )
                    })}
                  </RecommendationPresets>
                </div>
                <div className="configurator-actions">
                  <label className="recommendation-count">
                    <span>Количество рекомендаций</span>
                    <select value={recommendationCount} onChange={event => setRecommendationCount(Number(event.target.value))}>
                      {[3, 5, 10].map(count => <option key={count} value={count}>{count}</option>)}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="configurator-primary"
                    disabled={!canSubmitRecommendation}
                    onClick={() => void submitRecommendationRequest()}
                  >
                    Подобрать кино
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
            onEnlargePoster: openPoster,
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
                <button type="button" className="catalog-reset" onClick={retryPerson}>Повторить</button>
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
                      onEnlargePoster={openPoster}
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
            onEnlargePoster: openPoster,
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
          posterPreviewOpen={Boolean(enlargedImage?.mode)}
          {...getFilmographyDownloadState(filmographyPreview.work)}
          actions={{
            onClose: closeFilmographyPreview,
            onPointerEnter: clearPreviewTimer,
            onPointerLeave: scheduleFilmographyPreviewClose,
            onEnlargePoster: openPoster,
            onRequestDownload: submitDownloadRequest,
            onDownloadReview: submitDownloadReview,
          }}
        />
      )}

      {connectionDialog === 'telegram' && <TelegramDialog onClose={closeConnectionDialog} />}
      {connectionDialog === 'api' && <ExternalAPIDialog onClose={closeConnectionDialog} />}

      {enlargedImage?.mode === 'hover' && (
        <div className="poster-hover-lightbox" ref={hoverPosterRef} aria-hidden="true">
          <EnlargedPoster src={enlargedImage.src} alt="" />
        </div>
      )}
      {enlargedImage && enlargedImage.mode !== 'hover' && (
        <div
          className="image-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`Увеличенное изображение: ${enlargedImage.alt}`}
          onClick={closeEnlargedImage}
          onKeyDown={event => {
            if (enlargedImage.mode === 'modal' && event.key === 'Tab') event.preventDefault()
          }}
        >
          <button
            type="button"
            className="image-lightbox-close"
            autoFocus={enlargedImage.mode === 'modal'}
            onClick={closeEnlargedImage}
            aria-label="Закрыть увеличенное изображение"
          >
            ×
          </button>
          {enlargedImage.mode === 'modal' ? (
            <EnlargedPoster src={enlargedImage.src} alt={enlargedImage.alt} className="enlarged-poster" />
          ) : (
            <img src={enlargedImage.src} alt={enlargedImage.alt} onClick={event => event.stopPropagation()} />
          )}
        </div>
      )}
    </div>
  )
}

export default App

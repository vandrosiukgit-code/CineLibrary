import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FilmographyWork } from '../data/personApi'

interface MoviePreviewProps {
  movie: FilmographyWork
  anchor: HTMLElement
  manual: boolean
  documentary?: boolean
  config?: {
    maxWidth?: number
    requestDownload: 'enabled' | 'disabled' | 'hidden'
  }
  actions: {
    onClose: (restoreFocus: boolean) => void
    onPointerEnter: () => void
    onPointerLeave: () => void
    onRequestDownload?: () => Promise<void>
  }
}

export function MoviePreview({ movie, anchor, manual, documentary, config, actions }: MoviePreviewProps) {
  const titleId = useId()
  const panel = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const pendingDownload = useRef(false)
  const [downloadState, setDownloadState] = useState<'idle' | 'pending' | 'success' | 'error'>('idle')
  const download = config?.requestDownload ?? 'hidden'
  const onClose = actions.onClose
  const maxWidth = config?.maxWidth ?? 640

  useLayoutEffect(() => {
    const viewport = window.visualViewport
    const position = () => {
      const el = panel.current
      if (!el) return
      const box = anchor.getBoundingClientRect()
      const scrollBox = anchor.closest('[role="dialog"]')?.getBoundingClientRect()
      const leftEdge = viewport?.offsetLeft ?? 0
      const topEdge = viewport?.offsetTop ?? 0
      const viewWidth = viewport?.width ?? window.innerWidth
      const rightEdge = leftEdge + viewWidth
      const bottomEdge = topEdge + (viewport?.height ?? window.innerHeight)
      if (!anchor.isConnected || box.bottom <= Math.max(topEdge, scrollBox?.top ?? 0) ||
        box.top >= Math.min(bottomEdge, scrollBox?.bottom ?? bottomEdge) ||
        box.right <= leftEdge || box.left >= rightEdge) {
        onClose(false)
        return
      }
      const margin = 12
      const width = Math.min(maxWidth, viewWidth - margin * 2)
      const above = box.top - topEdge - margin - 4
      const below = bottomEdge - box.bottom - margin - 4
      const compact = viewWidth < 700 || Math.max(above, below) < 265
      const openAbove = above > below
      const limit = compact ? bottomEdge - topEdge - margin * 2 : Math.min(440, openAbove ? above : below)
      const left = compact
        ? leftEdge + (viewWidth - width) / 2
        : Math.min(Math.max(box.left, leftEdge + margin), rightEdge - margin - width)
      el.style.width = `${width}px`
      el.style.maxHeight = `${limit}px`
      el.style.left = `${left}px`
      el.style.top = !compact && !openAbove ? `${box.bottom + 4}px` : ''
      el.style.bottom = compact ? `${window.innerHeight - bottomEdge + margin}px`
        : openAbove ? `${window.innerHeight - box.top + 4}px` : ''
    }
    position()
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && panel.current?.contains(event.target)) return
      onClose(false)
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', position)
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', position)
      viewport?.removeEventListener('resize', position)
      viewport?.removeEventListener('scroll', position)
    }
  }, [anchor, maxWidth, onClose])

  useLayoutEffect(() => {
    if (manual) closeButton.current?.focus({ preventScroll: true })
  }, [anchor, manual])

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && !panel.current?.contains(target) && !anchor.contains(target)) {
        onClose(false)
      }
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose(manual)
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', escape, true)
    }
  }, [anchor, manual, onClose])

  const category = documentary ? 'Документальное кино' : movie.mediaType === 'tv' ? 'Сериал' : 'Фильм'
  const metadata = [movie.releaseYear, category, ...movie.genres].filter(Boolean).join(' · ')
  const requestDownload = async () => {
    if (pendingDownload.current || download !== 'enabled' || !actions.onRequestDownload) return
    pendingDownload.current = true
    setDownloadState('pending')
    try {
      await actions.onRequestDownload()
      setDownloadState('success')
    } catch {
      setDownloadState('error')
    } finally {
      pendingDownload.current = false
    }
  }

  return createPortal(
    <section className="movie-preview" ref={panel} role="dialog" aria-labelledby={titleId}
      onPointerEnter={actions.onPointerEnter} onPointerLeave={actions.onPointerLeave}>
      <header className="movie-preview-header">
        <h3 id={titleId}>{movie.title}</h3>
        <button type="button" className="movie-preview-close" ref={closeButton}
          aria-label="Закрыть предпросмотр" onClick={() => onClose(manual)}>×</button>
      </header>
      <div className="movie-preview-body" tabIndex={0} aria-label="Сведения о произведении">
        {movie.posterUrl ? <img className="movie-preview-poster" src={movie.posterUrl} alt="" /> : (
          <span className="movie-preview-poster movie-preview-poster-fallback">Нет постера</span>
        )}
        <div className="movie-preview-content">
          {movie.originalTitle && movie.originalTitle !== movie.title && <div>{movie.originalTitle}</div>}
          <div>{metadata}</div>
          <strong className="movie-preview-rating">{movie.voteAverage === null ? 'Нет оценки' : `★ ${movie.voteAverage.toFixed(1)} TMDB`}</strong>
          <p>{movie.overview || 'Описание отсутствует.'}</p>
        </div>
      </div>
      {download !== 'hidden' && <footer className="movie-preview-footer">
        <button type="button" className="movie-download-button"
          disabled={download !== 'enabled' || !actions.onRequestDownload || downloadState === 'pending'}
          onClick={requestDownload}>
          {downloadState === 'pending' ? 'Отправляем…' : 'Запросить загрузку'}
        </button>
        {downloadState === 'success' && <span role="status">Запрос отправлен.</span>}
        {downloadState === 'error' && <span role="alert">Не удалось отправить запрос.</span>}
      </footer>}
    </section>,
    document.body,
  )
}

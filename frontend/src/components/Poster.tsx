import { useEffect, useRef, useState, type ReactNode } from 'react'

export type ImagePreview = {
  src: string
  alt: string
  opener?: HTMLButtonElement
  mode?: 'hover' | 'modal'
}

const enlargedPosterSizes = '(min-width: 705px) and (min-height: 1108px) 620px, min(88vw, 56vh)'

const posterSizes = {
  catalog: '(max-width: 700px) calc((100vw - 52px) / 2), (max-width: 1100px) calc((100vw - 94px) / 3), calc((100vw - 184px) / 5)',
  filmography: '(max-width: 430px) 62px, 80px',
  preview: '(max-width: 700px) 82px, (max-height: 480px) 82px, 135px',
  detail: '(max-width: 700px) 110px, 160px',
  recommendation: '(max-width: 700px) 88px, 120px',
}

type PosterContext = keyof typeof posterSizes

function posterSources(src: string, context: PosterContext | 'enlarged') {
  const match = /^(https:\/\/image\.tmdb\.org\/t\/p\/)(?:[wh]\d+|original)(\/[^/\s,]+)$/i.exec(src)
  if (!match) return { src }

  const url = (width: number) => `${match[1]}w${width}${match[2]}`
  const fallback = context === 'enlarged' ? 500 : context === 'filmography' ? 185 : 342
  const widths = context === 'enlarged' ? [500, 780] : [185, 342, 500, 780]
  return {
    src: url(fallback),
    srcSet: widths.map(width => `${url(width)} ${width}w`).join(', '),
    sizes: context === 'enlarged' ? enlargedPosterSizes : posterSizes[context],
  }
}

export function EnlargedPoster({ src, alt, className }: { src: string; alt: string; className?: string }) {
  return <img {...posterSources(src, 'enlarged')} alt={alt} className={className} />
}

export function PosterButton({ src, title, context, onEnlarge, className = 'image-zoom-button', imageClassName, children }: {
  src: string
  title: string
  context: PosterContext
  onEnlarge: (image: ImagePreview) => void
  className?: string
  imageClassName?: string
  children?: ReactNode
}) {
  const timer = useRef<number | undefined>(undefined)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const unavailable = failedSrc === src
  useEffect(() => () => window.clearTimeout(timer.current), [])

  return (
    <button type="button" className={className}
      aria-label={unavailable ? `Нет постера: ${title}` : `Увеличить постер: ${title}`}
      aria-haspopup={unavailable ? undefined : 'dialog'} disabled={unavailable}
      onPointerEnter={event => {
        if (event.pointerType !== 'mouse' || unavailable) return
        const opener = event.currentTarget
        timer.current = window.setTimeout(() => onEnlarge({ src, alt: title, opener, mode: 'hover' }), 250)
      }}
      onPointerLeave={() => window.clearTimeout(timer.current)}
      onClick={event => {
        window.clearTimeout(timer.current)
        onEnlarge({ src, alt: title, opener: event.currentTarget, mode: 'modal' })
      }}>
      <img {...posterSources(src, context)} className={imageClassName} alt=""
        style={unavailable ? { visibility: 'hidden' } : undefined}
        onError={() => {
          window.clearTimeout(timer.current)
          setFailedSrc(src)
        }}
        loading={context === 'catalog' || context === 'filmography' || context === 'recommendation' ? 'lazy' : undefined} />
      {unavailable && <span className="poster-load-fallback">Нет постера</span>}
      {children}
    </button>
  )
}

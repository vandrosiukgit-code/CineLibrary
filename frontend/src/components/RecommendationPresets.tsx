import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  deleteRecommendationPreset, loadRecommendationPresets, RecommendationApiError, saveRecommendationPreset,
  type ConfiguratorPreset, type ConfiguratorPresetSettings, type RecommendationPresetSnapshot,
} from '../data/recommendationApi'

export type PresetOption = Pick<ConfiguratorPreset, 'id' | 'name' | 'preset' | 'version'> & {
  origin: ConfiguratorPreset['origin'] | 'builtin'
} & Partial<Pick<ConfiguratorPreset, 'schemaVersion' | 'staleTagIds' | 'staleFields' | 'aiDetails'>>

function isEditablePreset(preset: PresetOption) {
  return preset.origin === 'user' && preset.schemaVersion !== undefined
}

type Action =
  | { kind: 'create' }
  | { kind: 'apply' | 'copy' | 'update' | 'rename' | 'delete'; preset: PresetOption }

const titles = {
  create: 'Сохранить как пресет',
  update: 'Сохранить изменения',
  rename: 'Переименовать пресет',
  copy: 'Сохранить копию',
  apply: 'Применить пресет',
  delete: 'Удалить пресет',
}
function PresetDialog({ title, busy, close, children }: {
  title: string
  busy: boolean
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} className="connection-dialog recommendation-preset-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!busy) close() }}
    onKeyDown={event => event.stopPropagation()}
    onClick={event => event.stopPropagation()}>
    <h3 id={titleId}>{title}</h3>
    {children}
  </dialog>
}

export function RecommendationPresets({
  builtins, active, draft, draftChanged, validationError, describe,
  apply, setActive, reset, projectLegacy, children,
}: {
  builtins: PresetOption[] | undefined
  active: PresetOption | null
  draft: ConfiguratorPresetSettings
  draftChanged: boolean
  validationError: string
  describe: (preset: ConfiguratorPresetSettings) => string[]
  apply: (preset: PresetOption) => void
  setActive: (preset: PresetOption | null) => void
  reset: () => void
  projectLegacy: (legacy: RecommendationPresetSnapshot, kind: ConfiguratorPresetSettings['kind']) => PresetOption
  children?: ReactNode
}) {
  const kind = draft.kind
  const [presets, setPresets] = useState<PresetOption[]>([])
  const [selectedId, setSelectedId] = useState(active?.id ?? '')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [loadState, setLoadState] = useState<'loading' | 'done' | 'error'>('loading')
  const [status, setStatus] = useState('')
  const [action, setAction] = useState<Action | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const selected = presets.find(preset => preset.id === selectedId) ?? builtins?.find(preset => preset.id === selectedId)
  const activePersonal = presets.find(preset => preset.id === active?.id && isEditablePreset(preset))
  const aiPresets = presets.filter(preset => preset.origin === 'ai')

  useEffect(() => {
    const controller = new AbortController()
    loadRecommendationPresets(controller.signal).then(items => {
      if (!controller.signal.aborted) {
        setPresets(items.flatMap((item): PresetOption[] => 'preset' in item
          ? item.preset.kind === kind ? [item] : []
          : [{ ...projectLegacy(item, kind), origin: 'user', schemaVersion: undefined,
            staleTagIds: item.staleTagIds, staleFields: item.staleFields }]))
        setLoadState('done')
      }
    }).catch(() => {
      if (!controller.signal.aborted) setLoadState('error')
    })
    return () => controller.abort()
  }, [loadAttempt, kind, projectLegacy])

  function reload() {
    setLoadState('loading')
    setLoadAttempt(attempt => attempt + 1)
  }

  function begin(next: Action) {
    setError('')
    setStatus('')
    setAction(next)
    setName(next.kind === 'rename' || next.kind === 'update' ? next.preset.name : '')
  }

  function applyPreset(preset: PresetOption) {
    try {
      apply(preset)
      setStatus(`Применён пресет «${preset.name}».`)
      return true
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : 'Не удалось применить пресет'
      if (action) setError(message)
      else setStatus(message)
      return false
    }
  }

  function requestApply(preset: PresetOption) {
    if (draftChanged || preset.staleTagIds?.length || preset.staleFields?.length) begin({ kind: 'apply', preset })
    else applyPreset(preset)
  }

  async function confirm() {
    if (busy || !action) return
    if (action.kind === 'apply') {
      if (applyPreset(action.preset)) setAction(null)
      return
    }

    setBusy(true)
    setError('')
    try {
      if (action.kind === 'delete') {
        await deleteRecommendationPreset(action.preset.id)
        setPresets(current => current.filter(item => item.id !== action.preset.id))
        if (selectedId === action.preset.id) setSelectedId('')
        if (active?.id === action.preset.id) setActive(null)
        setStatus(`Пресет «${action.preset.name}» удалён.`)
      } else {
        const snapshot = action.kind === 'copy' ? action.preset.preset : draft
        const id = action.kind === 'rename' || action.kind === 'update' ? action.preset.id : undefined
        const saved = await saveRecommendationPreset(
          action.kind === 'rename' ? { name: name.trim() } : { name: name.trim(), preset: snapshot }, id,
        )
        setPresets(current => [...current.filter(item => item.id !== saved.id), saved]
          .sort((left, right) => left.name.localeCompare(right.name, 'ru')))
        setSelectedId(saved.id)
        if (action.kind === 'create' || action.kind === 'update') setActive(saved)
        if (action.kind === 'rename' && active?.id === saved.id) setActive({ ...active, name: saved.name, version: saved.version })
        setStatus(`Пресет «${saved.name}» сохранён.`)
      }
      setAction(null)
    } catch (reason) {
      if (reason instanceof RecommendationApiError && reason.status === 404) reload()
      setError(reason instanceof Error ? reason.message : 'Не удалось выполнить действие с пресетом')
    } finally {
      setBusy(false)
    }
  }

  const target = action && 'preset' in action ? action.preset : null
  const staleValues = [...(target?.staleTagIds ?? []), ...(target?.staleFields ?? [])]
  const snapshot = action?.kind === 'apply' || action?.kind === 'copy' ? action.preset.preset : draft
  const values = action && ['apply', 'copy', 'create', 'update'].includes(action.kind)
    ? describe(snapshot)
    : null
  const needsName = action && ['create', 'copy', 'update', 'rename'].includes(action.kind)

  const label = kind === 'emotional' ? 'Пресет настроения' : 'Пресет предпочтений'
  return <section className="recommendation-presets" aria-label={label}>
    <div className="recommendation-preset-actions">
      <label>
        {label}
        <select value={selected ? selectedId : ''} onChange={event => setSelectedId(event.target.value)}>
          <option value="">Выберите пресет</option>
          <optgroup label="Встроенные пресеты">
            {builtins?.map(preset => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
          </optgroup>
          {aiPresets.length > 0 && <optgroup label="AI-пресеты">
            {aiPresets.map(preset => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
          </optgroup>}
          <optgroup label="Мои пресеты">
            {presets.filter(preset => preset.origin === 'user').map(preset => (
              <option key={preset.id} value={preset.id}>
                {preset.name}{preset.schemaVersion === undefined && ' · часть старого пресета'}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      <button className="configurator-secondary" type="button" disabled={!selected || !builtins}
        onClick={() => selected && requestApply(selected)}>Применить</button>
    </div>
    {active && <p>{`Пресет «${active.name}»`}{draftChanged && ' · изменения в черновике'}</p>}
    {selected?.origin === 'ai' && selected.aiDetails && <div>
      <p>{selected.aiDetails.description}</p>
      <p>{selected.aiDetails.rationale}</p>
    </div>}
    {loadState === 'loading' && <p role="status">Загружаем пресеты…</p>}
    {loadState === 'error' && <div className="recommendation-preset-actions">
      <p role="alert">Не удалось загрузить пресеты.</p>
      <button type="button" className="configurator-secondary" onClick={reload}>Повторить загрузку пресетов</button>
    </div>}
    {status && <p role="status">{status}</p>}
    {children}
    <div className="recommendation-preset-actions">
      <button className="configurator-secondary" type="button" disabled={!!validationError || loadState === 'loading'}
        onClick={() => begin({ kind: 'create' })}>Сохранить как пресет</button>
      {activePersonal && draftChanged && <button className="configurator-secondary" type="button"
        disabled={!!validationError || loadState === 'loading'}
        onClick={() => begin({ kind: 'update', preset: activePersonal })}>Сохранить изменения</button>}
      <button className="configurator-secondary" type="button" disabled={!draftChanged && !active}
        onClick={() => { reset(); setSelectedId(''); setStatus('Настройки вкладки сброшены.') }}>Сбросить настройки вкладки</button>
    </div>
    {selected && <div className="recommendation-preset-actions" aria-label="Действия с выбранным пресетом">
      <button className="configurator-secondary" type="button" disabled={!builtins || loadState === 'loading'}
        onClick={() => begin({ kind: 'copy', preset: selected })}>Копировать</button>
      {isEditablePreset(selected) && <>
        <button className="configurator-secondary" type="button" disabled={loadState === 'loading'}
          onClick={() => begin({ kind: 'rename', preset: selected })}>Переименовать</button>
        <button className="configurator-secondary" type="button" disabled={loadState === 'loading'}
          onClick={() => begin({ kind: 'delete', preset: selected })}>Удалить</button>
      </>}
    </div>}
    {action && <PresetDialog
      title={action.kind === 'create' && activePersonal ? 'Сохранить как новый пресет' : titles[action.kind]}
      busy={busy} close={() => setAction(null)}>
      <form onSubmit={event => { event.preventDefault(); void confirm() }}>
        {action.kind === 'apply' && <>
          <p>{`Применить «${action.preset.name}» и заменить настройки этой вкладки?`}</p>
        </>}
        {action.kind === 'delete' && <p>{`Удалить «${action.preset.name}»?`}</p>}
        {staleValues.length > 0 && ['apply', 'copy', 'update'].includes(action.kind) &&
          <p role="status">{`Поля старого пресета требуют проверки: ${staleValues.join(', ')}.`}</p>}
        {needsName && <label>Название пресета
          <input value={name} maxLength={80} required disabled={busy} onChange={event => setName(event.target.value)} />
        </label>}
        {values && <div className="recommendation-preset-preview">
          {values.length ? <ul>{values.map(value => <li key={String(value)}>{value}</li>)}</ul> : <p>Без ограничений</p>}
        </div>}
        {error && <p className="configurator-error" role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={() => setAction(null)}>Отмена</button>
          <button type="submit" className="primary" disabled={busy || (!!needsName && !name.trim())}>
            {action.kind === 'apply' ? 'Применить пресет' : action.kind === 'delete' ? 'Удалить пресет' : 'Сохранить'}
          </button>
        </footer>
      </form>
    </PresetDialog>}
  </section>
}

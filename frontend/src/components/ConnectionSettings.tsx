import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  findTelegramChats, loadIntegrations, loadTelegramSettings, saveTelegramSettings,
  submitIntegration, testTelegramSettings, type ExternalIntegration, type TelegramChat,
  type TelegramSettings,
} from '../data/movieApi'
import './ConnectionSettings.css'

type CloseProps = { onClose: () => void }

function HelpLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}
    <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M14 4h6v6m0-6-10 10M10 5H5v14h14v-5" /></svg>
  </a>
}

function SettingsDialog({ title, subtitle, onClose, children }: CloseProps & {
  title: string; subtitle: string; children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} className="connection-dialog" aria-labelledby="connection-title"
    onCancel={event => { event.preventDefault(); onClose() }}
    onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation() }}
    onClick={event => {
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.target === event.currentTarget && (event.clientX < rect.left || event.clientX > rect.right
        || event.clientY < rect.top || event.clientY > rect.bottom)) onClose()
    }}>
    <header><h2 id="connection-title">{title}</h2><p>{subtitle}</p>
      <button type="button" aria-label="Закрыть настройки" onClick={onClose}>
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button>
    </header>
    {children}
  </dialog>
}

function SecretField({ label, configured, editing, value, onEdit, onChange }: {
  label: string; configured: boolean; editing: boolean; value: string
  onEdit: () => void; onChange: (value: string) => void
}) {
  return <div><label>{label}
    {configured && !editing
      ? <span className="connection-row"><span aria-label="Ключ сохранён">••••••••</span>
          <button type="button" onClick={onEdit}>Изменить</button></span>
      : <input type="password" autoComplete="new-password" value={value}
          onChange={event => onChange(event.target.value)} />}
  </label></div>
}

export function TelegramDialog({ onClose }: CloseProps) {
  const [saved, setSaved] = useState<TelegramSettings | null>(null)
  const [token, setToken] = useState('')
  const [editing, setEditing] = useState(false)
  const [chat, setChat] = useState('')
  const [chats, setChats] = useState<TelegramChat[]>([])
  const [busy, setBusy] = useState('load')
  const [message, setMessage] = useState('')
  useEffect(() => {
    let active = true
    loadTelegramSettings().then(settings => {
      if (active) { setSaved(settings); setChat(settings.chatId ?? '') }
    }).catch(() => { if (active) setMessage('Не удалось загрузить настройки. Откройте окно ещё раз.') })
      .finally(() => { if (active) setBusy('') })
    return () => { active = false }
  }, [])
  const dirty = !!token.trim() || chat.trim() !== (saved?.chatId ?? '')
  const hasToken = !!token.trim() || !!saved?.configured
  async function run(action: 'find' | 'test' | 'save') {
    setBusy(action)
    setMessage('')
    try {
      if (action === 'find') {
        setChats([])
        const found = await findTelegramChats(token.trim() || undefined)
        setChats(found)
        setMessage(found.length ? 'Выберите личный чат.' : 'Чат не найден. Отправьте боту /start и повторите поиск.')
      } else if (action === 'test') {
        await testTelegramSettings()
        setMessage('Тестовое сообщение отправлено в сохранённый чат.')
      } else {
        const settings = await saveTelegramSettings({ botToken: token.trim() || undefined, chatId: chat.trim() })
        setSaved(settings); setChat(settings.chatId ?? ''); setToken(''); setEditing(false); setChats([])
        setMessage('Настройки сохранены. Подключение не проверено.')
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Не удалось выполнить запрос.')
    } finally { setBusy('') }
  }
  function changeChat(value: string) { setChat(value); setMessage('') }
  return <SettingsDialog title="Telegram-бот" subtitle="Запросы на загрузку фильмов в Telegram" onClose={onClose}>
    <fieldset disabled={!!busy || !saved}>
      <p>{saved ? saved.configured ? 'Токен сохранён' : 'Не настроено' : busy ? 'Загрузка настроек…' : ''}</p>
      <SecretField label="Токен бота (Bot Token)" configured={!!saved?.configured} editing={editing}
        value={token} onEdit={() => setEditing(true)} onChange={value => { setToken(value); setChats([]); setMessage('') }} />
      <div><label htmlFor="connection-chat">Идентификатор чата (Chat ID)</label>
        <div className="connection-row"><input id="connection-chat" value={chat} inputMode="numeric"
          onChange={event => changeChat(event.target.value)} />
          <button disabled={!hasToken} onClick={() => run('find')}>{busy === 'find' ? 'Ищем…' : 'Найти чат'}</button>
        </div>
        {chats.map(item => <button className="connection-chat" key={item.chatId}
          onClick={() => changeChat(item.chatId)}>{item.label} · {item.chatId}</button>)}
      </div>
    </fieldset>
    <HelpLink href="https://core.telegram.org/bots/features#botfather-creating-and-managing-bots">Как создать Telegram-бота</HelpLink>
    <p role="status">{message || (dirty ? 'Для теста сохраните изменения.' : saved?.configured ? 'Подключение не проверено.' : '')}</p>
    <footer><button disabled={!!busy || !saved?.configured || dirty} onClick={() => run('test')}>
      {busy === 'test' ? 'Отправляем…' : 'Отправить тест'}</button>
      <button className="primary" disabled={!!busy || !saved || !dirty || !chat.trim() || !hasToken}
        onClick={() => run('save')}>{busy === 'save' ? 'Сохраняем…' : 'Сохранить'}</button></footer>
  </SettingsDialog>
}

export function ExternalAPIDialog({ onClose }: CloseProps) {
  const [providers, setProviders] = useState<ExternalIntegration[]>([])
  const [selected, setSelected] = useState('')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('load')
  const [message, setMessage] = useState('')
  const [destination, setDestination] = useState<string | null>(null)
  const service = providers.find(provider => provider.id === selected)
  const fields = Object.fromEntries(Object.entries(draft).map(([id, text]) => [id, text.trim()]).filter(([, text]) => text))
  const dirty = Object.keys(fields).length > 0
  const valid = service && service.credentialFields.every(field => !field.required || fields[field.id] || service.configured)
  useEffect(() => {
    let active = true
    loadIntegrations().then(items => {
      if (active) { setProviders(items); setSelected(items[0]?.id ?? '') }
    }).catch(() => { if (active) setMessage('Не удалось загрузить сервисы. Откройте окно ещё раз.') })
      .finally(() => { if (active) setBusy('') })
    return () => { active = false }
  }, [])
  function navigate(id: string) {
    setDestination(null); setDraft({}); setEditing(false); setMessage('')
    if (id) setSelected(id)
    else onClose()
  }
  function requestNavigation(id: string) {
    if (busy && busy !== 'load') return
    if (dirty) setDestination(id)
    else navigate(id)
  }
  async function submit(check: boolean) {
    if (!service || !valid || busy) return
    setBusy(check ? 'check' : 'save'); setMessage('')
    try {
      await submitIntegration(service.id, fields, check)
      if (check) {
        setMessage(dirty ? 'Авторизация с введённым ключом подтверждена.' : 'Авторизация с сохранённым ключом подтверждена.')
      } else {
        setProviders(items => items.map(item => item.id === selected ? { ...item, configured: true } : item))
        setDraft({}); setEditing(false); setMessage('Ключ сохранён.')
        if (destination !== null) navigate(destination)
      }
    } catch (error) {
      setDestination(null)
      setMessage(error instanceof Error ? error.message : 'Не удалось выполнить запрос.')
    } finally { setBusy('') }
  }
  return <SettingsDialog title="Внешние API" subtitle="Управление доступом к внешним сервисам"
    onClose={() => requestNavigation('')}>
    <fieldset disabled={!!busy || destination !== null}>
      {service && <>
        <div><label htmlFor="connection-provider">Выберите сервис</label>
          <select id="connection-provider" value={selected} onChange={event => requestNavigation(event.target.value)}>
            {providers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select><HelpLink href={service.documentationUrl}>Документация сервиса</HelpLink></div>
        <section><h3>{service.name}</h3><p>{service.description}</p></section>
        <div><p>{service.configured ? 'Ключ настроен' : 'Не настроен'}</p>
          {service.credentialFields.map(field => <SecretField key={service.id + field.id} label={field.label}
            configured={service.configured} editing={editing} value={draft[field.id] ?? ''}
            onEdit={() => setEditing(true)} onChange={value => { setDraft({ ...draft, [field.id]: value }); setMessage('') }} />)}
          <HelpLink href={service.credentialsUrl}>Получить ключ доступа</HelpLink></div>
      </>}
    </fieldset>
    <p role="status">{message || (busy === 'load' ? 'Загрузка сервисов…' : service && destination === null
      ? dirty ? 'Для проверки будет использован введённый ключ.' : service.configured ? 'Сохранённый ключ не проверен в этом окне.' : '' : '')}</p>
    {destination !== null ? <div><p>Сохранить изменения для {service?.name}?</p>
      <footer><button disabled={!!busy} onClick={() => setDestination(null)}>Отмена</button>
        <button disabled={!!busy} onClick={() => navigate(destination)}>Отбросить</button>
        <button className="primary" disabled={!!busy || !valid} onClick={() => submit(false)}>Сохранить</button></footer></div>
      : <footer><button disabled={!!busy || !valid} onClick={() => submit(true)}>
          {busy === 'check' ? 'Проверяем…' : 'Проверить подключение'}</button>
        <button className="primary" disabled={!!busy || !dirty || !valid} onClick={() => submit(false)}>
          {busy === 'save' ? 'Сохраняем…' : 'Сохранить'}</button></footer>}
  </SettingsDialog>
}

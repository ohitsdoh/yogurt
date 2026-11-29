import { useState } from 'react'
import type { ConversationSummary } from '../../../shared/types'
import { recentHistory } from '../../../shared/askPresentation'
import { t } from '../../../shared/i18n'
import { ConversationActions } from './ConversationActions'
import { Plus } from './Icons'

/**
 * Fork addition: Ask's past conversations down the side of the page, always there when the page is wide (the Recent
 * popover still has them when it's narrow). Its rows mirror Recent's (screens/ChatPage.tsx), with Claude threads marked.
 */
export function AskSidebar({ list, failed, selected, relative, onOpen, onNew, onEdit, onDeleted }: {
  /** undefined while loading */
  list?: ConversationSummary[]; failed: boolean; selected?: string; relative: (ms: number) => string
  onOpen: (id: string) => void; onNew: () => void
  onEdit: (edit: { id: string; title: string; kind: 'rename' | 'delete' }) => void; onDeleted: (id: string) => void
}) {
  const [showAll, setShowAll] = useState(false)
  const { groups, hasMore } = recentHistory(list ?? [], showAll ? Infinity : 30)
  return <aside className="ask-sidebar" aria-label={t('Conversations')} data-testid="ask-sidebar">
    <button type="button" className="ghost-btn ask-sidebar-new" onClick={onNew}><Plus size={14} aria-hidden="true" />{t('New chat')}</button>
    <div className="ask-sidebar-scroll">
      {failed && <p className="ask-history-empty">{t("Couldn't load your conversations.")}</p>}
      {list && !groups.some((g) => g.length) && <p className="ask-history-empty">{t('Your conversations will show up here.')}</p>}
      {[t('Today'), t('This week'), t('Earlier')].map((label, group) => !!groups[group].length && <section key={group}>
        <h2>{label}</h2><ul>{groups[group].map((c) => <li key={c.id} className="ask-history-row row-swap" aria-current={c.id === selected || undefined}
          onContextMenu={(e) => { e.preventDefault(); e.currentTarget.querySelector<HTMLButtonElement>('[data-testid="chat-menu"]')?.click() }}>
          <button className="ask-history-link" onClick={() => onOpen(c.id)} title={c.title || c.draft}>
            <strong>{c.title || c.draft || t('New chat')}</strong>
            <time className="row-swap-meta" dateTime={new Date(c.updatedAt).toISOString()}>{c.claude && <span className="ask-claude-mark">Claude · </span>}{relative(c.updatedAt)}</time>
          </button>
          <ConversationActions className="row-swap-actions" id={c.id} title={c.title} onDeleted={() => onDeleted(c.id)} onEdit={(kind) => onEdit({ id: c.id, title: c.title, kind })} />
        </li>)}</ul>
      </section>)}
      {hasMore && !showAll && <button className="ghost-btn ask-history-all" onClick={() => setShowAll(true)}>{t('Show all')}</button>}
    </div>
  </aside>
}

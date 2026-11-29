import { useState } from 'react'
import { t } from '../../../shared/i18n'
import { Pencil } from './Icons'

/**
 * Fork addition: a question in an Ask thread, with a pencil to edit it (onEdit, when it can be edited now). Sent edited,
 * the thread goes back to before it and asks it again (conversations.rewind).
 */
export function EditQuestion({ text, claude, testId, onEdit }: { text: string; claude: boolean; testId: string; onEdit?: (text: string) => void }) {
  const [editing, setEditing] = useState<string>()
  if (editing === undefined) return <p className="ask-question" data-testid={`${testId}-question`}>{text}{claude && <span className="ask-claude-mark"> · Claude</span>}
    {onEdit && <button type="button" className="ghost-btn workspace-icon ask-edit-open" data-testid={`${testId}-edit`} aria-label={t('Edit')} title={t('Edit')} onClick={() => setEditing(text)}><Pencil size={13} aria-hidden="true" /></button>}</p>
  return <form className="ask-edit" onSubmit={(e) => { e.preventDefault(); if (editing.trim() && onEdit) { onEdit(editing.trim()); setEditing(undefined) } }}>
    <textarea autoFocus data-testid={`${testId}-edit-input`} aria-label={t('Edit')} value={editing} rows={Math.min(8, editing.split('\n').length + 1)} onChange={(e) => setEditing(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(undefined) } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }} />
    <div className="ask-edit-actions"><button type="button" className="ghost-btn" onClick={() => setEditing(undefined)}>{t('Cancel')}</button>
      <button type="submit" className="workspace-button primary" disabled={!editing.trim() || !onEdit}>{t('Ask')}</button></div>
  </form>
}

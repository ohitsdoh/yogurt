import { t } from '../../../shared/i18n'
import { Check, FolderPlus, X } from './Icons'
import { toasts } from './TrashToast'
import { dayLabel } from '../dates'
import { useLive } from '../useLive'
import '../fork.css'

/**
 * Fork addition: folder suggestions from the other side. Under the sidebar's folders, projects that keep coming up in
 * meetings with no folder yet (main/memories/overview.ts); making one offers its meetings for it. On a folder's page,
 * the meetings suggested for it, to add or turn down one at a time or all at once.
 */
export function SuggestedFolders({ go }: { go: (route: string) => void }) {
  const ideas = useLive(() => window.yogurt.memories.folderIdeas(), () => [window.yogurt.memories.onChange, window.yogurt.folders.onChange], []) ?? []
  if (!ideas.length) return null
  const create = async (name: string) => {
    try { const f = await window.yogurt.memories.createIdeaFolder(name); if (f) go(`/folder/${f.id}`) }
    catch { toasts.add({ title: t("Yogurt couldn't make that change. Try again.") }) }
  }
  return <div className="suggested-folders" data-testid="suggested-folders">
    <p className="suggested-folders-title">Suggested folders</p>
    {ideas.map(i => <div key={i.name} className="suggested-folder" data-testid="suggested-folder">
      <button type="button" className="suggested-folder-make" title={`Make a folder for ${i.name}; its ${i.meetingIds.length} meetings are suggested for it`} onClick={() => void create(i.name)}>
        <FolderPlus size={15} aria-hidden="true" /><span className="truncate">{i.name}</span><small>{i.meetingIds.length}</small>
      </button>
      <button type="button" className="ghost-btn workspace-icon" data-testid="suggested-folder-dismiss" aria-label={`Don't suggest ${i.name}`} title={t('Dismiss suggestion')} onClick={() => void window.yogurt.memories.dismissIdea(i.name)}><X size={12} aria-hidden="true" /></button>
    </div>)}
  </div>
}

export function SuggestedMeetings({ folderId, open }: { folderId: string; open: (id: string) => void }) {
  const list = useLive(() => window.yogurt.folders.suggestedMeetings(folderId), () => [window.yogurt.folders.onChange, window.yogurt.meetings.onChange], [folderId]) ?? []
  if (!list.length) return null
  const fail = () => toasts.add({ title: t("Yogurt couldn't make that change. Try again.") })
  const add = (ids: string[]) => window.yogurt.folders.addMany(folderId, ids).then(ok => { if (!ok) fail() }, fail)
  const no = (id: string) => window.yogurt.folders.dismissSuggestion(id, folderId).catch(fail)
  return <section className="doc-section" data-testid="suggested-meetings" aria-label="Suggested meetings">
    <div className="doc-section-head">
      <h2>Suggested meetings</h2>
      {list.length > 1 && <button type="button" className="ghost-btn" data-testid="suggested-meetings-add-all" onClick={() => void add(list.map(m => m.id))}><Check size={14} aria-hidden="true" />Add all {list.length}</button>}
    </div>
    <ul className="doc-list">{list.map(m => <li key={m.id} className="suggested-meeting" data-testid="suggested-meeting">
      <button type="button" className="doc-row" onClick={() => open(m.id)}><span className="doc-row-text"><strong>{m.title}</strong></span><time className="doc-row-time">{dayLabel(m.startedAt)}</time></button>
      <button type="button" className="workspace-button" data-testid="suggested-meeting-add" onClick={() => void add([m.id])}>{t('Add to folder')}</button>
      <button type="button" className="ghost-btn workspace-icon" data-testid="suggested-meeting-dismiss" aria-label={t('Dismiss suggestion')} title={t('Dismiss suggestion')} onClick={() => void no(m.id)}><X size={14} aria-hidden="true" /></button>
    </li>)}</ul>
  </section>
}

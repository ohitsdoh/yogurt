import { fileBadge, fileSize } from '../../../shared/files'
import { useLive } from '../useLive'
import { ExternalLink, Paperclip } from './Icons'
import { toasts } from './TrashToast'
import '../fork.css'

/**
 * Fork addition: the files a note was made from (main/files/), under its title: click one to open the original in the
 * app the Mac uses for it. Nothing shows for a note without files. A note's files are in before it is shown, so they
 * are read once.
 */
export function NoteFiles({ meetingId }: { meetingId: string }) {
  const files = useLive(() => window.yogurt.files.list(meetingId), () => [], [meetingId])
  if (!files?.length) return null
  const gone = () => toasts.add({ title: "Yogurt couldn't find this file. It may have been removed." })
  const open = (id: string, reveal = false) => void window.yogurt.files.open(id, reveal).then(ok => ok || gone(), gone)
  return <ul className="note-files" data-testid="note-files" aria-label="Attached files">{files.map(f => {
    const badge = fileBadge(f.name)
    return <li key={f.id} className="note-file">
      <button type="button" className="note-file-open" data-testid="note-file" title={`Open ${f.name}`} onClick={() => open(f.id)}>
        <Paperclip size={14} aria-hidden="true" />
        {badge && <span className="note-file-badge">{badge}</span>}
        <span className="note-file-name">{f.name}</span>
        <span className="note-file-size">{fileSize(f.size)}</span>
      </button>
      <button type="button" className="ghost-btn workspace-icon" aria-label="Show in Finder" title={window.yogurt.platform === 'darwin' ? 'Show in Finder' : 'Show in folder'}
        onClick={() => open(f.id, true)}><ExternalLink size={13} aria-hidden="true" /></button>
    </li>
  })}</ul>
}

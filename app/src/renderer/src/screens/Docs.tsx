import { useCallback, useEffect, useRef, useState } from 'react'
import { DOC_ENTRY_MAX, DOC_TITLE_MAX, docTitle, logLine, withEntry, type Doc, type DocKind, type DocSummary } from '../../../shared/docs'
import type { Folder } from '../../../shared/types'
import { language, t } from '../../../shared/i18n'
import { BookOpen, Check, FileText, Plus, Trash2 } from '../components/Icons'
import { Editor } from '../components/Editor'
import { FolderGlyph } from '../components/FolderAppearance'
import { toasts } from '../components/TrashToast'
import { dayLabel } from '../dates'
import { useFolders } from '../folders'
import { useLive } from '../useLive'
import { LibraryEmpty } from './Home'
import '../fork.css'

/**
 * Fork addition: notes (main/docs/). A folder's page lists its notes above its meetings; /docs lists every note;
 * /doc/<id> is one note: its title, its folders, its text (saved as it is typed) and, for a log, a line to add an entry.
 */

/** the notes in a folder (or all of them), kept current; undefined while loading */
export const useDocs = (folderId?: string): DocSummary[] | undefined =>
  useLive(() => window.yogurt.docs.list(folderId), () => [window.yogurt.docs.onChange, window.yogurt.folders.onChange], [folderId])

const fail = () => toasts.add({ title: t("Yogurt couldn't make that change. Try again.") })

/** makes a note (in a folder when given) and opens it */
function useCreateDoc(go: (route: string) => void, folderId?: string) {
  const [creating, setCreating] = useState(false)
  const create = async (kind: DocKind) => {
    if (creating) return
    setCreating(true)
    try { go(`/doc/${(await window.yogurt.docs.create(kind, folderId)).id}`) }
    catch { fail() }
    finally { setCreating(false) }
  }
  return { creating, create }
}

function DocRow({ doc, go, showFolders }: { doc: DocSummary; go: (route: string) => void; showFolders?: boolean }) {
  const Icon = doc.kind === 'log' ? BookOpen : FileText
  return <li><button type="button" data-testid="doc-row" className="doc-row" onClick={() => go(`/doc/${doc.id}`)}>
    <span className="doc-row-icon" aria-hidden="true"><Icon size={16} /></span>
    <span className="doc-row-text"><strong>{docTitle(doc)}</strong><span>{doc.preview || (doc.kind === 'log' ? 'No entries yet' : 'Empty')}</span></span>
    {showFolders && doc.folders.length > 0 && <span className="doc-row-folders">{doc.folders.map(f => f.name).join(', ')}</span>}
    <time className="doc-row-time">{dayLabel(doc.updatedAt)}</time>
  </button></li>
}

/** a folder's notes, above its meetings */
export function FolderDocs({ folderId, go }: { folderId: string; go: (route: string) => void }) {
  const docs = useDocs(folderId)
  const { creating, create } = useCreateDoc(go, folderId)
  return <section className="doc-section" data-testid="folder-docs" aria-label="Notes">
    <div className="doc-section-head">
      <h2>Notes</h2>
      <div className="doc-section-actions">
        <button type="button" className="ghost-btn" data-testid="doc-new" disabled={creating} onClick={() => void create('note')}><Plus size={14} aria-hidden="true" />New file</button>
        <button type="button" className="ghost-btn" data-testid="doc-new-log" disabled={creating} onClick={() => void create('log')}><BookOpen size={14} aria-hidden="true" />New log</button>
      </div>
    </div>
    {docs && (docs.length ? <ul className="doc-list">{docs.map(d => <DocRow key={d.id} doc={d} go={go} />)}</ul>
      : <p className="doc-empty">Files you write here, and running logs, sit beside this folder's meetings.</p>)}
  </section>
}

/** every note, in a folder or not */
export function DocsPage({ go }: { go: (route: string) => void }) {
  const docs = useDocs()
  const { creating, create } = useCreateDoc(go)
  return <div data-testid="docs-page" className="native-folder"><div className="native-library"><div className="memories-page">
    <header className="memories-head">
      <div>
        <h1><FileText size={20} aria-hidden="true" /> Notes</h1>
        <p className="memories-note">Files and logs you write, in folders or on their own. Memories learns from them too.</p>
      </div>
      <div className="memories-actions">
        <button type="button" className="workspace-button" disabled={creating} onClick={() => void create('log')}>New log</button>
        <button type="button" className="workspace-button primary" data-testid="docs-new" disabled={creating} onClick={() => void create('note')}>New file</button>
      </div>
    </header>
    {docs && (docs.length ? <ul className="doc-list">{docs.map(d => <DocRow key={d.id} doc={d} go={go} showFolders />)}</ul>
      : <LibraryEmpty testId="docs-empty" icon={<FileText size={28} aria-hidden="true" />} title="No notes yet" description="Start one here, or from a folder's page." />)}
  </div></div></div>
}

/** saves what is typed a moment after typing stops, and at once when leaving */
function useSaver(id: string) {
  const pending = useRef<{ title?: string; body?: string }>({})
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const flush = useCallback(() => {
    clearTimeout(timer.current)
    const patch = pending.current
    pending.current = {}
    if (patch.title === undefined && patch.body === undefined) return
    void window.yogurt.docs.save(id, patch).then(ok => { if (!ok) fail() }, fail)
  }, [id])
  const change = useCallback((patch: { title?: string; body?: string }) => {
    pending.current = { ...pending.current, ...patch }
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, 600)
  }, [flush])
  useEffect(() => () => flush(), [flush])
  return { change, flush }
}

const entryTime = (at = new Date()) => at.toLocaleString(language(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** one note */
export function DocPage({ id, go }: { id: string; go: (route: string) => void }) {
  const [doc, setDoc] = useState<Doc | null>()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [entry, setEntry] = useState('')
  const [revision, setRevision] = useState(0)
  const saver = useSaver(id)
  // its folders, read again when they change (filed here, or a folder renamed or deleted); its words are this page's own
  const refolder = useCallback(() => void window.yogurt.docs.get(id).then(d => { if (d) setDoc(cur => cur ? { ...cur, folders: d.folders } : d) }, () => {}), [id])
  useEffect(() => {
    let live = true
    void window.yogurt.docs.get(id).then(d => { if (!live) return; setDoc(d); if (d) { setTitle(d.title); setBody(d.body) } }, () => { if (live) setDoc(null) })
    const off = window.yogurt.folders.onChange(refolder)
    return () => { live = false; off() }
  }, [id, refolder])
  if (doc === undefined) return <div className="native-folder" />
  if (doc === null) return <div className="native-folder"><div className="native-library">
    <LibraryEmpty testId="doc-missing" icon={<FileText size={28} aria-hidden="true" />} title="This note is gone" description="It was deleted, or moved to the Trash." />
  </div></div>

  const addEntry = () => {
    const text = entry.trim()
    if (!text) return
    const next = withEntry(body, logLine(text.slice(0, DOC_ENTRY_MAX), entryTime()))
    setBody(next); setEntry(''); setRevision(r => r + 1)
    saver.change({ body: next }); saver.flush()
  }
  const remove = async () => {
    saver.flush()
    if (!(await window.yogurt.docs.trash(id))) return
    go(doc.folders[0] ? `/folder/${doc.folders[0].id}` : '/docs')
    toasts.add({ title: 'Note deleted', timeout: 8000, data: { testId: 'doc-deleted-toast', actionTestId: 'doc-undo' },
      actionProps: { children: t('Undo'), onClick: async () => { if (await window.yogurt.docs.restore(id)) go(`/doc/${id}`) } } })
  }

  return <div data-testid="doc-page" className="native-folder"><div className="native-library"><div className="doc-page">
    <header className="doc-head">
      <input data-testid="doc-title" className="doc-title" aria-label="Title" placeholder={docTitle({ title: '', kind: doc.kind })} value={title} maxLength={DOC_TITLE_MAX}
        onChange={e => { setTitle(e.target.value); saver.change({ title: e.target.value }) }} onBlur={saver.flush}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
      <div className="doc-meta">
        <span className="doc-kind">{doc.kind === 'log' ? <><BookOpen size={13} aria-hidden="true" />Log</> : <><FileText size={13} aria-hidden="true" />File</>}</span>
        <DocFolders doc={doc} changed={refolder} />
        <button type="button" className="ghost-btn workspace-icon doc-delete" data-testid="doc-delete" aria-label={t('Delete')} title={t('Delete')} onClick={() => void remove()}><Trash2 size={15} aria-hidden="true" /></button>
      </div>
    </header>
    {doc.kind === 'log' && <form className="doc-entry" onSubmit={e => { e.preventDefault(); addEntry() }}>
      <input data-testid="doc-entry" aria-label="New entry" placeholder="Add an entry…" value={entry} maxLength={DOC_ENTRY_MAX} onChange={e => setEntry(e.target.value)} />
      <button type="submit" className="workspace-button" disabled={!entry.trim()}><Plus size={14} aria-hidden="true" />Add</button>
    </form>}
    <Editor key={revision} testId="doc-body" label="Note" className="doc-body min-h-[40vh]" markdown={body}
      placeholder={doc.kind === 'log' ? 'Entries appear here, newest first. You can edit them too.' : 'Write anything: plans, questions, what you heard.'}
      onChange={md => { setBody(md); saver.change({ body: md }) }} onBlur={saver.flush} />
  </div></div></div>
}

/** the folders a note is in, and a menu to file it in more or take it out */
function DocFolders({ doc, changed }: { doc: Doc; changed: () => void }) {
  const all = useFolders()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  const inIt = (f: Folder) => doc.folders.some(x => x.id === f.id)
  const label = doc.folders.length ? doc.folders.map(f => f.name).join(', ') : t('Add to folder')
  return <div ref={root} className="relative">
    <button type="button" data-testid="doc-folders" aria-haspopup="menu" aria-expanded={open} className="note-chip flex max-w-80 items-center gap-1.5 rounded-md border border-line px-2.5 text-[13px] text-muted" onClick={() => setOpen(o => !o)}>
      {doc.folders[0] ? <FolderGlyph appearance={doc.folders[0]} size={14} /> : <Plus size={14} aria-hidden="true" />}<span className="truncate">{label}</span>
    </button>
    {open && <div role="menu" aria-label={t('Add to folder')} className="menu-entry absolute start-0 top-full z-30 mt-2 max-h-80 w-60 overflow-y-auto rounded-xl border border-line bg-float p-1.5 shadow-[var(--shadow)]">
      {all?.length ? all.map(f => <button key={f.id} type="button" role="menuitemcheckbox" aria-checked={inIt(f)} data-testid="doc-folder-option"
        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-start text-sm hover:bg-[var(--line)]"
        onClick={() => void window.yogurt.docs.setFolder(doc.id, f.id, !inIt(f)).then(ok => { if (ok) changed(); else fail() }, fail)}>
        <FolderGlyph appearance={f} size={15} /><span className="min-w-0 flex-1 truncate">{f.name}</span>{inIt(f) && <Check size={15} aria-hidden="true" className="shrink-0 text-accent" />}
      </button>) : <p className="px-3 py-2 text-sm text-muted">No folders yet.</p>}
    </div>}
  </div>
}

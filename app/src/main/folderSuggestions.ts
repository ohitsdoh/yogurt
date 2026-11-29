import { createHash } from 'node:crypto'
import { folderSuggestionPrompt, parseFolderSuggestions, shouldSuggestFolder } from '../shared/folderSuggestion'
import type { Store } from './store'
import type { Queue } from './notes/queue'
import type { NotesModel } from './notes/model'

/** when the folders change, meetings this recent are asked again even if filed; older ones only while in no folder */
const RECENT_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Suggest folders after the summary is ready; filing waits for the person's choice. Fork change: up to three folders
 * at a time, and a filed meeting can still get folders it is not in yet (a meeting can be in several).
 */
export function createFolderSuggestions(o: { store: Store; queue: Queue; model: Pick<NotesModel, 'llm'>; changed: () => void; now?: () => number }) {
  const { store } = o
  const now = o.now ?? Date.now
  const queued = new Set<string>()
  // Appearance and sidebar order do not change a folder's meaning.
  // v3: several folders per meeting, so every meeting gets one more try
  const fingerprint = () => createHash('sha256').update('v3' + JSON.stringify(store.folders().map(f => [f.id, f.name]).sort((a, b) => a[0].localeCompare(b[0])))).digest('hex')
  /** the folders still open to suggest: not filed in, not suggested before, not turned down */
  const candidates = (id: string) => {
    const taken = new Set([...store.foldersOf(id).map(f => f.id), ...store.folderSuggestions(id).map(s => s.folderId)])
    return store.folders().filter(f => !taken.has(f.id))
  }
  const eligible = (id: string, stamp: string) => {
    // asked with this folder set already: nothing else needs reading
    const attempted = store.suggestionAttempt(id)
    if (attempted === stamp) return false
    const m = store.meeting(id)
    return !!m && shouldSuggestFolder({ candidates: candidates(id).length, trashed: m.trashedAt != null, recording: m.state === 'recording',
      summary: !!store.notes(id).enhanced, attempted, fingerprint: stamp })
  }
  function schedule(id: string) {
    if (queued.has(id) || !eligible(id, fingerprint())) return
    const requested = fingerprint()
    queued.add(id)
    void o.queue.enqueue(async signal => {
      const stamp = fingerprint()
      if (!eligible(id, stamp)) return
      const m = store.meeting(id)!
      const folders = candidates(id).map(f => ({ id: f.id, name: f.name, examples: store.folderMeetingIds(f.id).slice(0, 4).map(id => store.meeting(id)!.title) }))
      const llm = await o.model.llm(signal)
      const prompt = folderSuggestionPrompt(folders, { ...m, summary: store.notes(id).enhanced! })
      // Do not quietly drop folders when an unusually large library exceeds the model's context.
      if ((await llm.count([prompt]))[0] + 256 > llm.contextSize) {
        if (!signal.aborted) store.saveFolderSuggestions(id, [], stamp)
        return
      }
      const answer = await llm.chat(prompt, () => {}, { maxTokens: 256, temperature: 0 })
      if (signal.aborted || fingerprint() !== stamp) return
      // the person may have filed it somewhere, or trashed it, while the model was thinking
      const open = new Set(candidates(id).map(f => f.id))
      const live = store.meeting(id)?.trashedAt == null
      store.saveFolderSuggestions(id, live ? parseFolderSuggestions(answer, folders).filter(p => open.has(p.folderId)) : [], stamp)
      o.changed()
    }, 'folder', id).catch(e => console.error('suggesting a folder failed', id, e)).finally(() => { queued.delete(id); if (fingerprint() !== requested) schedule(id) })
  }
  /** meetings worth asking again: recent or in no folder, and not yet asked with the folders as they are now */
  function refresh() {
    const rows = store.db.prepare(`SELECT m.id FROM meetings m JOIN notes n ON n.meeting_id = m.id WHERE m.trashed_at IS NULL AND n.enhanced IS NOT NULL
      AND m.suggestion_attempt IS NOT ? AND (m.started_at >= ? OR NOT EXISTS (SELECT 1 FROM folder_meetings fm WHERE fm.meeting_id = m.id))
      ORDER BY m.started_at DESC`).all(fingerprint(), now() - RECENT_MS)
    for (const row of rows) schedule(String(row.id))
  }
  return { schedule, refresh }
}

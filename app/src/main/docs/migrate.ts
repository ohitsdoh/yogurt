import type { DatabaseSync } from 'node:sqlite'
import { learnStamp } from '../memories/store'

/**
 * Fork: notes and logs (once their own docs and folder_docs tables) became meeting notes: one kind of note, which can
 * be typed in, recorded in, or made from an uploaded file. Each doc turns into a meeting note with the same id, title,
 * words, folders, date and place in the Trash. What Memories learned from it stays, now pointing at the note, and is
 * not learned again. Runs at every launch on Yogurt's own database (whose docs then go), and in a backup merge with the
 * backup as `from` (backup.ts), so an older backup's notes come in the same way. A doc whose id is already a meeting
 * here is left as it is here.
 */

type Row = Record<string, unknown>
const has = (db: DatabaseSync, t: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)

/** the docs in `from` turned into notes in `into`; how many */
export function migrateDocs(into: DatabaseSync, from: DatabaseSync = into): number {
  const memories = has(into, 'memories_learned') && has(into, 'memories_facts')
  // facts from a note now come from the same id as a meeting note (also for docs moved before this ran)
  if (memories) into.exec(`UPDATE memories_facts SET sources = replace(sources, '"type":"note"', '"type":"meeting"') WHERE sources LIKE '%"type":"note"%'`)
  if (!has(from, 'docs')) return 0
  const docs = from.prepare('SELECT * FROM docs ORDER BY created_at').all() as Row[]
  if (!docs.length) return 0
  const exists = into.prepare('SELECT 1 FROM meetings WHERE id = ?')
  const meeting = into.prepare(`INSERT INTO meetings (id, title, started_at, ended_at, event_id, app, attendees, state, title_source, trashed_at)
    VALUES (?, ?, ?, NULL, NULL, NULL, '[]', 'prepared', 'user', ?)`)
  const notes = into.prepare('INSERT INTO notes (meeting_id, mine, enhanced, edited) VALUES (?, ?, NULL, 0) ON CONFLICT(meeting_id) DO NOTHING')
  const places = has(from, 'folder_docs') ? from.prepare('SELECT folder_id, added_at FROM folder_docs WHERE doc_id = ?') : undefined
  const place = into.prepare('INSERT OR IGNORE INTO folder_meetings (folder_id, meeting_id, added_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM folders WHERE id = ?)')
  const learned = memories ? into.prepare('SELECT 1 FROM memories_learned WHERE source = ?') : undefined
  const learn = memories ? into.prepare('INSERT INTO memories_learned (source, stamp, at) VALUES (?, ?, ?) ON CONFLICT(source) DO UPDATE SET stamp = excluded.stamp, at = excluded.at') : undefined
  const forget = memories ? into.prepare('DELETE FROM memories_learned WHERE source = ?') : undefined
  let moved = 0
  into.exec('SAVEPOINT migrate_docs')
  try {
    for (const d of docs) {
      const id = String(d.id)
      if (!exists.get(id)) {
        const body = String(d.body ?? '')
        const title = String(d.title ?? '').trim() || (d.kind === 'log' ? 'Untitled log' : 'Untitled note')
        meeting.run(id, title, Number(d.created_at), d.trashed_at == null ? null : Number(d.trashed_at))
        notes.run(id, body)
        for (const p of (places?.all(id) ?? []) as Row[]) place.run(String(p.folder_id), id, Number(p.added_at), String(p.folder_id))
        // learned as it is now: Memories doesn't read it again until its words change
        if (learned?.get(`doc:${id}`)) learn!.run(`meeting:${id}`, learnStamp(null, body), Date.now())
        moved++
      }
      forget?.run(`doc:${id}`)
    }
    if (from === into) into.exec('DELETE FROM docs')
    into.exec('RELEASE migrate_docs')
  } catch (e) { into.exec('ROLLBACK TO migrate_docs; RELEASE migrate_docs'); throw e }
  return moved
}

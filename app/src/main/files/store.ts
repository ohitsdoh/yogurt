import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { NoteFile } from '../../shared/files'

/**
 * Fork addition: the originals of uploaded files. Each is copied into its note's own folder on disk
 * (meetings/<meeting id>/files/<file id>/<its name>), so a backup carries it with the note's recordings and deleting
 * the note for good removes it; the meeting_files table (tied to meetings, so backups merge it too) says which files a
 * note holds. The path kept is relative to that folder: a backup restored on another Mac still finds them.
 */
type Row = Record<string, unknown>

/** a name safe to keep on disk: no folders, nothing hidden, not too long; the shown name is kept as given */
export const diskName = (name: string): string => {
  const base = basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+/, '_').trim()
  return (base || 'file').slice(-150)
}

export class FileStore {
  constructor(private db: DatabaseSync, private meetingsDir: string, private now = Date.now) {
    db.exec(`CREATE TABLE IF NOT EXISTS meeting_files (id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        name TEXT NOT NULL, size INTEGER NOT NULL, rel_path TEXT NOT NULL, added_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS meeting_files_meeting ON meeting_files(meeting_id, added_at);`)
  }

  /** the file copied into the note's folder (a clone where the disk can make one) and kept with it; name: as shown */
  async add(meetingId: string, from: string, name: string, size: number): Promise<NoteFile> {
    const id = randomUUID(), rel = join('files', id, diskName(name)), dir = join(this.meetingsDir, meetingId, 'files', id)
    await mkdir(dir, { recursive: true })
    try {
      await copyFile(from, join(this.meetingsDir, meetingId, rel), constants.COPYFILE_FICLONE)
      this.db.prepare('INSERT INTO meeting_files (id, meeting_id, name, size, rel_path, added_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, meetingId, name, size, rel, this.now())
    } catch (e) {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
      throw e
    }
    return { id, name, size }
  }
  /** a note's files, oldest first */
  list(meetingId: string): NoteFile[] {
    return (this.db.prepare('SELECT id, name, size FROM meeting_files WHERE meeting_id = ? ORDER BY added_at, id').all(meetingId) as Row[])
      .map((r) => ({ id: String(r.id), name: String(r.name), size: Number(r.size) }))
  }
  /** where the original is on disk; undefined for one that is gone, or a path that would leave the note's folder (a tampered backup) */
  path(id: string): string | undefined {
    const r = this.db.prepare('SELECT meeting_id, rel_path FROM meeting_files WHERE id = ?').get(id) as Row | undefined
    if (!r) return undefined
    const root = resolve(this.meetingsDir, String(r.meeting_id))
    const full = resolve(root, String(r.rel_path))
    return full.startsWith(root + sep) ? full : undefined
  }
}

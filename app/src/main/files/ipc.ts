import type { IpcMain } from 'electron'
import { stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import { FILE_MAX_BYTES, FILES_PER_UPLOAD, titleFromName, type UploadFailure, type UploadResult } from '../../shared/files'
import { isId } from '../ipcArgs'
import { createFileNote, publishMeetingChange } from '../meeting'
import type { Store } from '../store'
import type { FileStore } from './store'

/**
 * Fork addition: uploads' calls (preload's yogurt.files). An upload makes one note a file (meeting.ts createFileNote),
 * its words read out of the file (`read`: in a utility process, files/reader.ts), the original copied in beside it.
 * The page sends paths the person picked or dropped (preload turns File objects into paths); each is checked to be a
 * plain file of a sensible size before it is read.
 */
export function hookFilesIpc(ipc: IpcMain, d: {
  files: FileStore; store: Pick<Store, 'folder' | 'deleteMeeting'>
  read: (path: string) => Promise<{ text: string; truncated: boolean }>
  shell: { openPath(path: string): Promise<string>; showItemInFolder(path: string): void }
}) {
  const { files } = d

  /** one file into a note of its own (its id), or why it couldn't be, with nothing left behind */
  async function upload(path: string, folderId: string | undefined): Promise<{ id: string } | { reason: UploadFailure['reason'] }> {
    const info = await stat(path).catch(() => undefined)
    if (!info?.isFile()) return { reason: 'unreadable' }
    if (info.size > FILE_MAX_BYTES) return { reason: 'too-big' }
    const name = basename(path)
    // a file whose words can't be read (a scanned PDF, a picture, a damaged file) still becomes a note holding it
    const { text, truncated } = await d.read(path).catch((e) => { console.warn('reading an uploaded file failed', name, e); return { text: '', truncated: false } })
    const mine = truncated ? `${text}\n\n…\n\n*(The rest of this file was too long to bring into the note. The whole file is attached.)*` : text
    const m = createFileNote({ title: titleFromName(name), mine, folderId })
    try { await files.add(m.id, path, name, info.size) } catch (e) {
      console.error('keeping an uploaded file failed', name, e)
      d.store.deleteMeeting(m.id)
      return { reason: 'failed' }
    }
    // the windows hear of it once its file is in
    publishMeetingChange(m.id)
    return { id: m.id }
  }

  ipc.handle('files:upload', async (_e, paths: unknown, target?: { folderId?: unknown }): Promise<UploadResult> => {
    if (!Array.isArray(paths) || !paths.length || paths.length > FILES_PER_UPLOAD || !paths.every((p) => typeof p === 'string' && isAbsolute(p) && p.length < 4096)) throw new Error('Invalid files')
    const folderId = target?.folderId
    if (folderId !== undefined && (!isId(folderId) || !d.store.folder(folderId))) throw new Error('Invalid folder')
    const out: UploadResult = { meetingIds: [], failed: [] }
    // one at a time: each is read whole, and a big PDF takes a moment
    for (const p of paths as string[]) {
      const r = await upload(p, folderId as string | undefined).catch((e) => { console.error('uploading a file failed', e); return { reason: 'failed' as const } })
      if ('id' in r) out.meetingIds.push(r.id); else out.failed.push({ name: basename(p), reason: r.reason })
    }
    return out
  })
  ipc.handle('files:list', (_e, meetingId: unknown) => (isId(meetingId) ? files.list(meetingId) : []))
  /** the original opened in the app the Mac uses for it, or shown in Finder (reveal); false when it is gone */
  ipc.handle('files:open', async (_e, id: unknown, reveal?: unknown) => {
    const path = isId(id) ? files.path(id) : undefined
    if (!path) return false
    if (reveal === true) { d.shell.showItemInFolder(path); return true }
    return (await d.shell.openPath(path)) === ''
  })
}

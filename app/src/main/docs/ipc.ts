import type { IpcMain } from 'electron'
import { asDocKind, DOC_BODY_MAX, DOC_TITLE_MAX } from '../../shared/docs'
import { isId, text } from '../ipcArgs'
import type { DocStore } from './store'

/** Fork addition: notes' calls (preload's yogurt.docs), each checked before it is used; every change tells the windows */
export function hookDocsIpc(ipc: IpcMain, d: { docs: DocStore; changed: () => void }) {
  const { docs } = d
  /** a change made tells the windows; what it gives back goes to the page */
  const told = (ok: boolean) => { if (ok) d.changed(); return ok }
  ipc.handle('docs:list', (_e, folderId?: unknown) => folderId === undefined ? docs.list() : isId(folderId) ? docs.list(folderId) : [])
  ipc.handle('docs:get', (_e, id: unknown) => (isId(id) ? docs.doc(id) ?? null : null))
  ipc.handle('docs:create', (_e, kind: unknown, folderId?: unknown) => {
    const k = asDocKind(kind)
    if (!k || (folderId !== undefined && !isId(folderId))) throw new Error('Invalid note')
    const doc = docs.create({ kind: k, folderId: folderId as string | undefined })
    d.changed()
    return doc
  })
  ipc.handle('docs:save', (_e, id: unknown, patch: { title?: unknown; body?: unknown }) => {
    if (!isId(id) || !patch || typeof patch !== 'object') return false
    const title = patch.title === undefined ? undefined : text(patch.title, DOC_TITLE_MAX)
    const body = patch.body === undefined ? undefined : text(patch.body, DOC_BODY_MAX)
    if ((patch.title !== undefined && title === undefined) || (patch.body !== undefined && body === undefined)) return false
    return told(docs.save(id, { title, body }))
  })
  ipc.handle('docs:trash', (_e, id: unknown) => told(isId(id) && docs.trash(id)))
  ipc.handle('docs:restore', (_e, id: unknown) => told(isId(id) && docs.restore(id)))
  ipc.handle('docs:folder', (_e, id: unknown, folderId: unknown, on: unknown) => told(isId(id) && isId(folderId) && typeof on === 'boolean' && docs.setFolder(id, folderId, on)))
}

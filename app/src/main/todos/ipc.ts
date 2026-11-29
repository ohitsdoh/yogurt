import type { IpcMain } from 'electron'
import { TODO_MAX, tidyTodo } from '../../shared/todos'
import { isId, text } from '../ipcArgs'
import type { TodoStore } from './store'

/** Fork addition: to-dos' calls (preload's yogurt.todos), each checked before it is used; every change tells the windows */
export function hookTodosIpc(ipc: IpcMain, d: { todos: TodoStore; changed: () => void }) {
  const { todos } = d
  const id = (x: unknown) => (Number.isInteger(x) && (x as number) > 0 ? x as number : undefined)
  const words = (x: unknown) => { const t = text(x, TODO_MAX * 2); return t === undefined ? undefined : tidyTodo(t) || undefined }
  const done = <T>(v: T) => { if (v) d.changed(); return v }
  ipc.handle('todos:list', (_e, folderId?: unknown) => folderId === undefined ? todos.list() : isId(folderId) ? todos.list(folderId) : [])
  ipc.handle('todos:add', (_e, t: unknown, folderId?: unknown) => {
    const w = words(t)
    if (!w || (folderId !== undefined && !isId(folderId))) return undefined
    return done(todos.add(w, folderId as string | undefined))
  })
  ipc.handle('todos:done', (_e, n: unknown, on: unknown) => { const i = id(n); return done(i !== undefined && typeof on === 'boolean' && todos.setDone(i, on)) })
  ipc.handle('todos:edit', (_e, n: unknown, t: unknown) => { const i = id(n), w = words(t); return done(i !== undefined && !!w && todos.edit(i, w)) })
  ipc.handle('todos:delete', (_e, n: unknown) => { const i = id(n); return done(i !== undefined && todos.remove(i)) })
  ipc.handle('todos:restore', (_e, n: unknown) => { const i = id(n); return done(i !== undefined && todos.restore(i)) })
}

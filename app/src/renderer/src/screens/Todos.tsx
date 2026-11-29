import { useEffect, useRef, useState } from 'react'
import { TODO_MAX, type Todo } from '../../../shared/todos'
import { t } from '../../../shared/i18n'
import { Checkbox } from '../components/Checkbox'
import { ListChecks, Plus, X } from '../components/Icons'
import { toasts } from '../components/TrashToast'
import { dayLabel } from '../dates'
import { LibraryEmpty } from './Home'
import '../fork.css'

/**
 * Fork addition: the person's to-dos (main/todos/). After each meeting, the next steps that are theirs show up here, in
 * the meeting's folders; they check them off, reword them, delete them, or add their own. A folder's page lists its
 * own; /todos lists every one.
 */

const fail = () => toasts.add({ title: t("Yogurt couldn't make that change. Try again.") })
const openCount = (todos: Todo[]) => todos.filter(x => !x.doneAt).length

/** a folder's to-dos (or every one), kept current (undefined while loading), and checking one off, shown at once */
function useTodos(folderId?: string) {
  const [todos, setTodos] = useState<Todo[]>()
  useEffect(() => {
    let seq = 0
    const load = () => { const current = ++seq; void window.yogurt.todos.list(folderId).then(list => { if (current === seq) setTodos(list) }, () => {}) }
    load()
    const offs = [window.yogurt.todos.onChange(load), window.yogurt.folders.onChange(load), window.yogurt.meetings.onChange(load)]
    return () => { seq++; offs.forEach(off => off()) }
  }, [folderId])
  // checked at once; the list settles when main says it changed
  const toggle = (todo: Todo, on: boolean) => {
    setTodos(list => list?.map(x => x.id === todo.id ? { ...x, doneAt: on ? Date.now() : null } : x))
    void window.yogurt.todos.setDone(todo.id, on).then(ok => { if (!ok) fail() }, fail)
  }
  return { todos, toggle }
}

function TodoRow({ todo, go, onDone }: { todo: Todo; go: (route: string) => void; onDone: (done: boolean) => void }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(todo.text)
  const cancelled = useRef(false)
  const save = () => {
    setEditing(false)
    const next = draft.replace(/\s+/g, ' ').trim()
    if (!cancelled.current && next && next !== todo.text) void window.yogurt.todos.edit(todo.id, next).then(ok => { if (!ok) fail() }, fail)
  }
  const remove = async () => {
    if (!(await window.yogurt.todos.remove(todo.id).catch(() => false))) return fail()
    toasts.add({ title: 'To-do deleted', timeout: 6000, data: { testId: 'todo-deleted-toast', actionTestId: 'todo-undo' },
      actionProps: { children: t('Undo'), onClick: () => void window.yogurt.todos.restore(todo.id) } })
  }
  return <li className="todo-row row-swap" data-testid="todo" data-done={todo.doneAt ? true : undefined}>
    <Checkbox aria-label={todo.doneAt ? `Mark "${todo.text}" not done` : `Mark "${todo.text}" done`} data-testid="todo-check" checked={!!todo.doneAt} onChange={e => onDone(e.target.checked)} />
    <div className="todo-body">
      {editing ? <input data-testid="todo-edit" className="todo-input" aria-label="To-do" autoFocus value={draft} maxLength={TODO_MAX}
        onFocus={e => { cancelled.current = false; e.currentTarget.select() }} onChange={e => setDraft(e.target.value)} onBlur={save}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { cancelled.current = true; e.currentTarget.blur() } }} />
        : <button type="button" className="todo-text" data-testid="todo-text" title="Click to edit" onClick={() => { setDraft(todo.text); setEditing(true) }}>{todo.text}</button>}
      {todo.meeting && <span className="todo-from">from <button type="button" className="text-action" onClick={() => go(`/note/${todo.meeting!.id}`)}>{todo.meeting.title}</button> · {dayLabel(todo.meeting.startedAt)}</span>}
    </div>
    <button type="button" className="ghost-btn workspace-icon row-swap-actions" data-testid="todo-delete" aria-label={t('Delete')} title={t('Delete')} onClick={() => void remove()}><X size={14} aria-hidden="true" /></button>
  </li>
}

/** the list itself: an add line, the open ones, and the checked-off ones folded away */
function TodoList({ folderId, go, todos, toggle }: { folderId?: string; go: (route: string) => void; todos: Todo[]; toggle: (todo: Todo, on: boolean) => void }) {
  const [text, setText] = useState('')
  const [showDone, setShowDone] = useState(false)
  const open = todos.filter(x => !x.doneAt), done = todos.filter(x => x.doneAt)
  const rows = (list: Todo[]) => <ul className="todo-list">{list.map(x => <TodoRow key={x.id} todo={x} go={go} onDone={on => toggle(x, on)} />)}</ul>
  const add = async () => {
    const words = text.trim()
    if (!words) return
    setText('')
    if (!(await window.yogurt.todos.add(words, folderId).catch(() => undefined))) { setText(words); fail() }
  }
  return <>
    <form className="todo-add" onSubmit={e => { e.preventDefault(); void add() }}>
      <Plus size={14} aria-hidden="true" />
      <input data-testid="todo-add" aria-label="Add a to-do" placeholder="Add a to-do…" value={text} maxLength={TODO_MAX} onChange={e => setText(e.target.value)} />
    </form>
    {open.length > 0 && rows(open)}
    {done.length > 0 && <>
      <button type="button" className="text-action todo-done-toggle" data-testid="todo-done-toggle" aria-expanded={showDone} onClick={() => setShowDone(s => !s)}>{showDone ? '▾' : '▸'} Done ({done.length})</button>
      {showDone && rows(done)}
    </>}
  </>
}

/** a folder's to-dos, on its page */
export function FolderTodos({ folderId, go }: { folderId: string; go: (route: string) => void }) {
  const { todos, toggle } = useTodos(folderId)
  if (!todos) return null
  const left = openCount(todos)
  return <section className="doc-section" data-testid="folder-todos" aria-label="To-dos">
    <div className="doc-section-head"><h2>My to-dos{left > 0 && <span className="todo-count"> · {left}</span>}</h2></div>
    {!todos.length && <p className="doc-empty">Your next steps from this folder's meetings land here after each one. Add your own too.</p>}
    <TodoList folderId={folderId} go={go} todos={todos} toggle={toggle} />
  </section>
}

/** every to-do */
export function TodosPage({ go }: { go: (route: string) => void }) {
  const { todos, toggle } = useTodos()
  const left = todos ? openCount(todos) : 0
  return <div data-testid="todos-page" className="native-folder"><div className="native-library"><div className="memories-page">
    <header className="memories-head">
      <div>
        <h1><ListChecks size={20} aria-hidden="true" /> To-dos</h1>
        <p className="memories-note">What you said you'd do, from every meeting's next steps, plus your own.{todos && <> {left} open.</>}</p>
      </div>
    </header>
    {todos && <TodoList go={go} todos={todos} toggle={toggle} />}
    {todos && !todos.length && <LibraryEmpty testId="todos-empty" icon={<ListChecks size={28} aria-hidden="true" />} title="Nothing to do yet"
      description="When a meeting's summary lists something for you under Next steps, it shows up here." />}
  </div></div></div>
}

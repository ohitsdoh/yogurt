import { afterEach, describe, expect, it, vi } from 'vitest'
import { openStore } from '../src/main/store'
import { TodoStore } from '../src/main/todos/store'
import { hookTodos } from '../src/main/todos'
import { isMine, myNextSteps, selfNames, tidyTodo } from '../src/shared/todos'

const stores: ReturnType<typeof openStore>[] = []
afterEach(() => { stores.splice(0).forEach(s => s.close()) })
const summary = (steps: string[]) => ['## Launch plan', '- **Tuesday** launch.', '## Next steps', ...steps].join('\n')

describe('to-dos from next steps (fork: shared/todos.ts)', () => {
  const me = selfNames(['Daniel Oh'])
  it('knows the person by You, their full name or their first name, alone or with others', () => {
    expect(me).toEqual(['you', 'me', 'myself', 'daniel oh', 'daniel'])
    for (const n of ['You', 'You:', 'Daniel Oh', 'daniel', 'You and Bo', 'Bo, Daniel']) expect(isMine(n, me)).toBe(true)
    for (const n of ['Bo Park', 'The others', 'Danielle', 'Them']) expect(isMine(n, me)).toBe(false)
  })
  it("reads the person's own lines from Next steps, once each, tidied", () => {
    const md = summary([
      '- **Bo Park:** Send the release notes draft by Friday.',
      '- **You:** Share the launch plan with the team.',
      '- **Daniel**: send **redlines** to [legal](https://x.y) by Friday',
      '- **You:** Share the launch plan with the team!',
      '- Plain bullet with no name.',
    ])
    expect(myNextSteps(md, me)).toEqual(['Share the launch plan with the team.', 'Send redlines to legal by Friday'])
  })
  it('reads Action items too, and the last section of a summary in another language', () => {
    expect(myNextSteps('## Action items\n- **You:** Book the room', me)).toEqual(['Book the room'])
    expect(myNextSteps('## Notas\n- Algo.\n## Próximos pasos\n- **Daniel:** Enviar el borrador', me)).toEqual(['Enviar el borrador'])
    expect(myNextSteps('## Notas\n- **Daniel:** said hi', me).length).toBe(1)
    expect(myNextSteps('## Notes\n- Nothing for anyone.', me)).toEqual([])
    expect(myNextSteps('', me)).toEqual([])
  })
  it('tidies words typed by hand', () => {
    expect(tidyTodo('  call   **Priya**  ')).toBe('Call Priya')
    expect(tidyTodo('x'.repeat(600))).toHaveLength(500)
  })
  it('knows every name the person goes by', () => {
    expect(selfNames(['Daniel Oh', 'Dan O', ''])).toEqual(['you', 'me', 'myself', 'daniel oh', 'dan o', 'daniel', 'dan'])
  })
})

const hookFor = (store: ReturnType<typeof openStore>, todos: TodoStore, name: () => string, changed = vi.fn()) =>
  hookTodos({ todos, meeting: (id) => store.meeting(id), enhanced: (id) => store.notes(id).enhanced, names: () => [name()], changed })

function setup(name = 'Daniel Oh') {
  const store = openStore(':memory:'); stores.push(store)
  let now = 1000
  const todos = new TodoStore(store.db, () => now)
  const changed = vi.fn()
  const hook = hookFor(store, todos, () => name, changed)
  const meeting = (title: string, startedAt: number, steps: string[]) => {
    const m = store.createMeeting({ title, startedAt, endedAt: startedAt + 1, eventId: null, app: null, attendees: [], state: 'done' })
    store.setNotes(m.id, { enhanced: summary(steps) })
    return m
  }
  return { store, todos, hook, changed, meeting, tick: (ms = 1) => { now += ms } }
}

describe('to-do list (fork: main/todos/)', () => {
  it("adds a meeting's next steps for the person once, and keeps what they checked off or deleted", () => {
    const { store, todos, hook, changed, meeting, tick } = setup()
    const m = meeting('Acme sync', 10, ['- **You:** Send redlines', '- **You:** Book legal review', '- **Bo:** Draft the deck'])
    hook.summarized(m.id)
    expect(changed).toHaveBeenCalledTimes(1)
    const [a, b] = todos.list()
    expect(todos.list().map(t => t.text)).toEqual(['Send redlines', 'Book legal review'])
    expect(a.meeting).toEqual({ id: m.id, title: 'Acme sync', startedAt: 10 })
    tick(); todos.setDone(a.id, true); todos.remove(b.id)
    // the summary is written again, with one more step: only that one is new
    store.setNotes(m.id, { enhanced: summary(['- **You:** Send redlines', '- **You:** Book legal review', '- **You:** Call Priya']) })
    expect(hook.syncAll()).toBe(1)
    expect(todos.list().map(t => [t.text, !!t.doneAt])).toEqual([['Call Priya', false], ['Send redlines', true]])
    // unchanged: nothing read again
    expect(hook.syncAll()).toBe(0)
    expect(todos.restore(b.id)).toBe(true)
    expect(todos.list()).toHaveLength(3)
  })
  it("lists a folder's to-dos: from its meetings and added there by hand", () => {
    const { store, todos, hook, meeting } = setup()
    const acme = store.createFolder('Acme'), other = store.createFolder('Other')
    const m1 = meeting('Acme sync', 20, ['- **You:** Send redlines'])
    const m2 = meeting('Hiring', 30, ['- **You:** Post the role'])
    store.addToFolder(acme.id, m1.id)
    hook.syncAll()
    const mine = todos.add('Ask Priya about the clause', acme.id)!
    expect(mine).toMatchObject({ text: 'Ask Priya about the clause', folderId: acme.id, meeting: null })
    expect(todos.list(acme.id).map(t => t.text).sort()).toEqual(['Ask Priya about the clause', 'Send redlines'])
    expect(todos.list(other.id)).toEqual([])
    expect(todos.list().map(t => t.text)).toEqual(['Ask Priya about the clause', 'Post the role', 'Send redlines'])
    // a meeting in the Trash takes its to-dos out of sight; filed elsewhere, they follow it
    store.trashMeeting(m2.id)
    expect(todos.list().map(t => t.text)).not.toContain('Post the role')
    store.addToFolder(other.id, m1.id)
    expect(todos.list(other.id).map(t => t.text)).toEqual(['Send redlines'])
  })
  it('puts open ones first, newest meeting first, then done ones by when they were done', () => {
    const { todos, tick } = setup()
    const a = todos.add('A')!; tick()
    const b = todos.add('B')!; tick()
    const c = todos.add('C')!; tick()
    todos.setDone(a.id, true); tick(); todos.setDone(c.id, true)
    expect(todos.list().map(t => t.text)).toEqual(['B', 'C', 'A'])
    expect(todos.edit(b.id, 'B, reworded')).toBe(true)
    expect(todos.setDone(c.id, false)).toBe(true)
    expect(todos.list().map(t => t.text)).toEqual(['C', 'B, reworded', 'A'])
  })
  it('reads a summary edited by hand once it has settled', () => {
    vi.useFakeTimers()
    try {
      const { store, todos, hook, changed, meeting } = setup()
      const m = meeting('Sync', 1, ['- **You:** Send dec'])
      hook.edited(m.id)
      store.setNotes(m.id, { enhanced: summary(['- **You:** Send deck']) })
      hook.edited(m.id)
      vi.advanceTimersByTime(14_000)
      expect(todos.list()).toEqual([])
      vi.advanceTimersByTime(2_000)
      expect(todos.list().map(t => t.text)).toEqual(['Send deck'])
      expect(changed).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })
  it("doesn't read a meeting while it records, in the Trash, or with no summary", () => {
    const { store, todos, hook } = setup()
    const live = store.createMeeting({ title: 'Live', startedAt: 1, endedAt: null, eventId: null, app: null, attendees: [], state: 'recording' })
    store.setNotes(live.id, { enhanced: summary(['- **You:** Something']) })
    const empty = store.createMeeting({ title: 'Empty', startedAt: 2, endedAt: 3, eventId: null, app: null, attendees: [], state: 'done' })
    hook.summarized(live.id); hook.summarized(empty.id)
    expect(todos.list()).toEqual([])
  })
  it('reads again when the person changes their name', () => {
    let name = 'Sam Rivera'
    const store = openStore(':memory:'); stores.push(store)
    const todos = new TodoStore(store.db)
    const hook = hookFor(store, todos, () => name)
    const m = store.createMeeting({ title: 'Sync', startedAt: 1, endedAt: 2, eventId: null, app: null, attendees: [], state: 'done' })
    store.setNotes(m.id, { enhanced: summary(['- **Daniel:** Send redlines']) })
    expect(hook.syncAll()).toBe(0)
    name = 'Daniel Oh'
    expect(hook.syncAll()).toBe(1)
  })
})

import type { NotesModel } from './notes/model'
import type { Queue } from './notes/queue'
import type { Store } from './store'
import type { AskStep } from '../shared/types'
import { chatContext, type History } from './chat'
import { fenceMd, isDiagram, splitFences } from '../shared/fence'
import { claudeLane } from './claude'

/**
 * Fork addition: Ask edits a meeting's own notes ("My notes") when asked to, in a thread about that one meeting:
 * "add the pricing discussion to my notes" adds to the end of them, "clean up my notes" writes them again with the
 * change, and "undo" right after puts back what was there. Saved the way the iPhone's notes are (notes.phoneMine):
 * an open note takes them at once, unless the person typed there meanwhile.
 */

type Kind = 'add' | 'edit' | 'undo'
type Save = (meetingId: string, md: string) => 'saved' | 'busy' | 'too-long' | 'failed'

/** a question about the notes, not a request to change them */
const QUESTION = /^\s*(what|when|where|who|whom|whose|why|how|which|did|do|does|is|are|was|were|has|have|had|tell me|show me|summari[sz]e)\b/i
const ADD = /\b(add|put|append|include|insert|save|jot|write|note down|record|stick)\b[\s\S]*\b(to|in|into|onto)\s+(my\s+|the\s+)?notes?\b/i
const EDIT = /\b(update|edit|change|rewrite|re-?word|clean\s*up|tidy|fix|remove|delete|drop|replace|shorten|condense|reorgani[sz]e|restructure|format|rephrase)\b[\s\S]*\b(my|the)\s+notes?\b/i
const UNDO = /^\s*(undo|revert|put (them|it) back)\b/i

/** what each meeting's notes were before Ask last changed them: "undo" puts them back (until Yogurt quits) */
const before = new Map<string, string>()
let save: Save | undefined

/** where edits are saved: index.ts hands in notes.replace for My notes */
export const setNotesSaver = (fn: Save): void => { save = fn }

/** whether this question asks to change the meeting's notes, and how */
export function notesRequest(question: string, meetingId: string): Kind | null {
  if (UNDO.test(question)) return before.has(meetingId) ? 'undo' : null
  if (QUESTION.test(question)) return null
  return ADD.test(question) ? 'add' : EDIT.test(question) ? 'edit' : null
}

const prompts = {
  add: (request: string) => [
    'They asked you to add something to their notes:', '<request>', request, '</request>', '',
    'Write only the new text to add to the end of their notes, in Markdown: short "- " bullets or a short paragraph, from what was said in the meeting.',
    'When they ask for a diagram, draw it as a Mermaid code block (```mermaid).',
    'Never repeat what their notes already say. Never make anything up. Only the text to add: no introduction, no closing line, and no code fence around the whole of it.',
  ],
  edit: (request: string) => [
    'They asked you to change their notes:', '<request>', request, '</request>', '',
    'Write their complete notes again with that change made, in Markdown. Keep everything else as they wrote it.',
    'Never make anything up. Only the notes: no introduction, no closing line, no code fences.',
  ],
}
/** a model's answer as notes: without the code fence some wrap Markdown in */
const asNotes = (text: string) => text.trim().replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i, '$1').trim()

type Deps = { store: Pick<Store, 'meeting' | 'notes' | 'segments'>; queue: Pick<Queue, 'enqueue'>; model: Pick<NotesModel, 'llm'> }

/** shaped like chat.ts's ask(), so Ask runs it in place of an answer; yields what it did, once */
export async function* askNotes(d: Deps, meetingId: string, request: string, history: History,
  o: { signal?: AbortSignal; claude?: boolean; onStart?: () => void; onComplete?: (answer: string) => void; onStep?: (step: AskStep) => void } = {}): AsyncIterable<string> {
  let reply = ''
  await (o.claude ? claudeLane : d.queue).enqueue(async (stop) => {
    if (o.signal?.aborted) return
    const signal = o.signal ? AbortSignal.any([stop, o.signal]) : stop
    o.onStart?.()
    const m = d.store.meeting(meetingId)
    if (!m || !save) throw new Error('No such meeting')
    const kind = notesRequest(request, meetingId)
    const mine = d.store.notes(meetingId).mine
    const done = (md: string, said: string) => {
      const r = save!(meetingId, md)
      if (r === 'saved') { before.set(meetingId, mine); reply = said }
      else reply = r === 'busy' ? "Your notes have changes that aren't saved yet: try again in a moment." : "Yogurt couldn't save your notes."
    }
    if (kind === 'undo') {
      const was = before.get(meetingId)!
      before.delete(meetingId)
      const r = save(meetingId, was)
      reply = r === 'saved' ? 'Put your notes back the way they were.' : "Yogurt couldn't put your notes back."
      return
    }
    // "add that diagram to my notes": the one just drawn, exactly, with nothing to ask a model
    const drawn = kind === 'add' && /\b(diagram|chart|graph|flow)/i.test(request)
      ? (history.at(-1) && splitFences(history.at(-1)!.answer).filter((p) => 'source' in p && isDiagram(p.language)).at(-1)) : undefined
    if (drawn && 'source' in drawn) {
      const block = fenceMd(drawn.language, drawn.source)
      done(mine.trim() ? `${mine.trimEnd()}\n\n${block}` : block, `Added the diagram to your notes. Say "undo" to take it out.`)
      return
    }
    o.onStep?.({ kind: 'reading', title: m.title })
    const llm = await d.model.llm(signal, { claude: o.claude })
    // the meeting as Ask reads it, with room left for the notes and what is written
    const context = chatContext(m, d.store.notes(meetingId), d.store.segments(meetingId), Math.max(2000, llm.contextSize - 4000))
    // the last answers too: "add that diagram to my notes" means the one just drawn
    const earlier = history.slice(-2).flatMap((h) => ['<asked>', h.question, '</asked>', '<answered>', h.answer, '</answered>'])
    const prompt = [context, '', 'The notes the person wrote themselves on this meeting (Markdown):', '<my_notes>', mine.trim() || '(none yet)', '</my_notes>', '',
      ...(earlier.length ? ['Earlier in this chat about the meeting:', ...earlier, ''] : []),
      ...prompts[kind === 'add' ? 'add' : 'edit'](request)].join('\n')
    const out = asNotes(await llm.chat(prompt, () => {}, { maxTokens: 2048 }))
    if (signal.aborted) return
    if (!out) { reply = "Yogurt couldn't work out what to write in your notes."; return }
    if (kind === 'add') done(mine.trim() ? `${mine.trimEnd()}\n\n${out}` : out, `Added to your notes:\n\n${out}\n\nSay "undo" to take it out.`)
    else done(out, 'Updated your notes. Say "undo" to put back the previous version.')
  }, 'chat', meetingId)
  if (reply) { o.onComplete?.(reply); yield reply }
}

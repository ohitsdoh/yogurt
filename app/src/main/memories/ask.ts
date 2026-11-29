import type { ask } from '../chat'
import { memoriesNow } from '.'
import { memoryCommand } from './prompts'

/**
 * Fork addition: telling Yogurt something to remember in any Ask thread. "remember that Adam owns onboarding" keeps it at once;
 * "forget that Adam owns onboarding" takes out the fact nearest it. Everything else is a question.
 */
export const memoryRequest = (question: string): 'remember' | 'forget' | null => memoriesNow() ? memoryCommand(question)?.op ?? null : null

/** typed as chat.ts's ask(), so Ask runs it in place of an answer (it needs only the request); yields what it did, once */
export const askMemories: typeof ask = async function* (_d, _meetingId, request, _history, o = {}) {
  const memories = memoriesNow(), said = memoryCommand(request)
  if (!memories || !said) throw new Error('Not a request for memories')
  o.onStart?.()
  let reply: string
  if (said.op === 'remember') {
    await memories.remember(said.what.charAt(0).toUpperCase() + said.what.slice(1) + '.')
    reply = `Got it, I'll remember that: ${said.what}.`
  } else {
    const gone = await memories.forget(said.what)
    reply = gone ? `Forgot: ${gone.subject ? `${gone.subject}: ` : ''}${gone.text}` : "I couldn't find anything like that in what I know."
  }
  o.onComplete?.(reply)
  yield reply
}

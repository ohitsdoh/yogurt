import type { ask } from '../chat'
import { brainNow } from '.'
import { brainCommand } from './prompts'

/**
 * Fork addition: telling the brain something in any Ask thread. "remember that Adam owns onboarding" keeps it at once;
 * "forget that Adam owns onboarding" takes out the fact nearest it. Everything else is a question.
 */
export const brainRequest = (question: string): 'remember' | 'forget' | null => brainNow() ? brainCommand(question)?.op ?? null : null

/** typed as chat.ts's ask(), so Ask runs it in place of an answer (it needs only the request); yields what it did, once */
export const askBrain: typeof ask = async function* (_d, _meetingId, request, _history, o = {}) {
  const brain = brainNow(), said = brainCommand(request)
  if (!brain || !said) throw new Error('Not a request for the brain')
  o.onStart?.()
  let reply: string
  if (said.op === 'remember') {
    await brain.remember(said.what.charAt(0).toUpperCase() + said.what.slice(1) + '.')
    reply = `Got it, I'll remember that: ${said.what}.`
  } else {
    const gone = await brain.forget(said.what)
    reply = gone ? `Forgot: ${gone.subject ? `${gone.subject}: ` : ''}${gone.text}` : "I couldn't find anything like that in what I know."
  }
  o.onComplete?.(reply)
  yield reply
}

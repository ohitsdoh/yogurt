import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { viaClaude } from '../src/shared/claude'
import { claudeLlm } from '../src/main/claude'

describe('viaClaude', () => {
  it('finds the prefix and takes it off', () => {
    expect(viaClaude('/claude what did we decide?')).toEqual({ claude: true, text: 'what did we decide?' })
    expect(viaClaude('  /Claude: shorter')).toEqual({ claude: true, text: 'shorter' })
    expect(viaClaude('/claude')).toEqual({ claude: true, text: '' })
  })
  it('leaves everything else alone', () => {
    expect(viaClaude('what did /claude say?')).toEqual({ claude: false, text: 'what did /claude say?' })
    expect(viaClaude('/claudette')).toEqual({ claude: false, text: '/claudette' })
    expect(viaClaude('')).toEqual({ claude: false, text: '' })
  })
})

describe('claudeLlm', () => {
  let dir: string
  const fake = (name: string, body: string) => { const p = join(dir, name); writeFileSync(p, `#!/bin/sh\n${body}\n`); chmodSync(p, 0o755); return p }
  const delta = (t: string) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } })
  const use = (bin: string) => { process.env.YOGURT_CLAUDE_BIN = bin }
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'yogurt-claude-')) })
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); delete process.env.YOGURT_CLAUDE_BIN })

  it('streams the answer and reads the prompt from stdin', async () => {
    const bin = fake('ok', `cat > "${dir}/prompt.txt"\necho '${delta('Hel')}'\necho '${delta('lo')}'\necho '{"type":"result","subtype":"success","is_error":false,"result":"Hello"}'`)
    use(bin)
    const tokens: string[] = []
    const answer = await claudeLlm().chat('the prompt', (t) => tokens.push(t))
    expect(answer).toBe('Hello')
    expect(tokens).toEqual(['Hel', 'lo'])
    expect(readFileSync(join(dir, 'prompt.txt'), 'utf8')).toBe('the prompt')
  })

  it('fails with what Claude Code said', async () => {
    const bin = fake('err', `cat > /dev/null\necho '{"type":"result","subtype":"error","is_error":true,"result":"Not logged in"}'\nexit 1`)
    use(bin)
    await expect(claudeLlm().chat('x', () => {})).rejects.toThrow('Not logged in')
  })

  it('a stop returns what was written so far', async () => {
    const bin = fake('slow', `cat > /dev/null\necho '${delta('partial')}'\nsleep 5`)
    use(bin)
    const ac = new AbortController()
    const answer = claudeLlm(ac.signal).chat('x', () => ac.abort())
    await expect(answer).resolves.toBe('partial')
  })
})

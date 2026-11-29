import { useState } from 'react'
import { Node, mergeAttributes } from '@tiptap/core'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { t } from '../../shared/i18n'
import { Fence } from './components/Diagram'
import { command } from './keys'

/**
 * Fork addition: a fenced block in the notes editor (shared/fence.ts): a diagram drawn, or code shown as written, with
 * Edit to change its source and Remove, when the notes can be edited.
 */
function FenceView({ node, updateAttributes, deleteNode, editor }: NodeViewProps) {
  const source = String(node.attrs.source ?? '')
  const [draft, setDraft] = useState<string>()
  const save = () => { if (draft !== undefined && draft !== source) updateAttributes({ source: draft }); setDraft(undefined) }
  return <NodeViewWrapper className="fence-block" contentEditable={false}>
    {draft === undefined ? <Fence language={String(node.attrs.language ?? '')} source={source} pending={!!node.attrs.pending} />
      : <textarea className="fence-edit" value={draft} autoFocus spellCheck={false} rows={Math.min(16, draft.split('\n').length + 1)}
        onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setDraft(undefined); if (e.key === 'Enter' && command(e)) save() }} />}
    {editor.isEditable && <div className="fence-actions">
      {draft === undefined ? <button type="button" className="text-action" onClick={() => setDraft(source)}>{t('Edit')}</button>
        : <button type="button" className="text-action" onClick={save}>{t('Save')}</button>}
      <button type="button" className="text-action" onClick={() => deleteNode()}>{t('Remove')}</button>
    </div>}
  </NodeViewWrapper>
}

export const FenceNode = Node.create({
  name: 'fence',
  group: 'block',
  atom: true,
  addAttributes: () => ({
    language: { default: '', parseHTML: (el) => el.getAttribute('data-language') ?? '', renderHTML: (a) => ({ 'data-language': a.language }) },
    // the source as written: never read as a number, as TipTap's default attribute parsing would
    source: { default: '', parseHTML: (el) => el.getAttribute('data-source') ?? '', renderHTML: (a) => ({ 'data-source': a.source }) },
    pending: { default: false, rendered: false },
  }),
  // copy and paste inside the editor go through these
  parseHTML: () => [{ tag: 'div[data-fence]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-fence': '' })],
  addNodeView: () => ReactNodeViewRenderer(FenceView),
})

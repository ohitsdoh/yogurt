import { useRef, useState, type DragEvent } from 'react'
import { FILES_PER_UPLOAD, type UploadResult } from '../../../shared/files'
import { t } from '../../../shared/i18n'
import { toasts } from './TrashToast'
import '../fork.css'

/**
 * Fork addition: uploading files (main/files/), picked or dropped. Each file becomes a note of its own; what happens
 * next (open it, attach it to Ask) is the caller's. The folder page and Ask's composer share this.
 */

const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes('Files')
const why = { 'too-big': 'too big', unreadable: "couldn't be read", failed: "couldn't be saved" } as const

export function useFileUpload(o: { folderId?: string; onUploaded: (r: UploadResult) => void }) {
  const [uploading, setUploading] = useState(false)
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  /** dragenter and dragleave fire for every child crossed: over the target while this is above zero */
  const depth = useRef(0)
  const busy = useRef(false)

  const upload = async (files: File[]) => {
    if (!files.length || busy.current) return
    if (files.length > FILES_PER_UPLOAD) toasts.add({ title: `Only the first ${FILES_PER_UPLOAD} files were uploaded.` })
    busy.current = true; setUploading(true)
    try {
      const r = await window.yogurt.files.upload(files.slice(0, FILES_PER_UPLOAD), o.folderId ? { folderId: o.folderId } : undefined)
      for (const f of r.failed) toasts.add({ title: `${f.name} ${why[f.reason]}`, data: { testId: 'upload-failed-toast' } })
      if (r.meetingIds.length) o.onUploaded(r)
    } catch { toasts.add({ title: t("Yogurt couldn't make that change. Try again.") }) }
    finally { busy.current = false; setUploading(false) }
  }

  const drop = {
    onDragEnter: (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); depth.current++; setOver(true) },
    onDragOver: (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy' },
    onDragLeave: (e: DragEvent) => { if (!hasFiles(e)) return; if (--depth.current <= 0) { depth.current = 0; setOver(false) } },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault(); depth.current = 0; setOver(false)
      void upload([...e.dataTransfer.files])
    },
  }
  const field = <input ref={input} type="file" multiple hidden data-testid="file-upload-input" tabIndex={-1}
    onChange={e => { const files = [...e.currentTarget.files ?? []]; e.currentTarget.value = ''; void upload(files) }} />
  return { uploading, over, pick: () => input.current?.click(), field, drop }
}

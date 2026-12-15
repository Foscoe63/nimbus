import { useEffect, useState } from 'react'
import { FolderOpen, X } from 'lucide-react'
import { Button, Modal, TextArea, TextField } from '../common'
import { api } from '../../lib/api'
import type { Project } from '../../lib/types'

export interface ProjectDraft {
  name: string
  instructions: string
  path?: string
}

/** Create or edit a project: name, instructions (added to every chat in it) and an optional folder. */
export function NewProjectModal(p: {
  open: boolean
  project?: Project | null
  initialPath?: string
  onClose(): void
  onSave(draft: ProjectDraft): void
}) {
  const [name, setName] = useState('')
  const [instructions, setInstructions] = useState('')
  const [path, setPath] = useState('')

  useEffect(() => {
    if (!p.open) return
    setName(p.project?.name || (p.initialPath ? p.initialPath.split('/').filter(Boolean).pop() || '' : ''))
    setInstructions(p.project?.instructions || '')
    setPath(p.project?.path || p.initialPath || '')
  }, [p.open, p.project, p.initialPath])

  const ok = name.trim().length > 0
  const save = (): void => {
    if (ok) p.onSave({ name: name.trim(), instructions: instructions.trim(), path: path || undefined })
  }

  return (
    <Modal open={p.open} onClose={p.onClose} title={p.project ? 'Edit project' : 'New project'} width={520}>
      <form
        className="np"
        onSubmit={(e) => { e.preventDefault(); save() }}
      >
        <TextField label="Name" data-autofocus value={name} onValueChange={setName} placeholder="e.g. Thesis notes" maxLength={80} />
        <TextArea
          label="Instructions"
          hint="Nimbus follows these in every chat in this project."
          rows={5}
          value={instructions}
          onValueChange={setInstructions}
          placeholder="Tone, background, rules to follow…"
        />
        <div className="np-folder">
          <div className="np-folder-label">Folder <span className="nb-muted">(optional)</span></div>
          <div className="np-folder-row">
            <span className="np-folder-path nb-truncate">{path || 'No folder linked'}</span>
            <Button type="button" size="sm" icon={<FolderOpen size={14} />} onClick={async () => { const d = await api.pickFolder(); if (d) setPath(d) }}>
              Choose…
            </Button>
            {path && <Button type="button" size="sm" variant="ghost" icon={<X size={14} />} onClick={() => setPath('')} aria-label="Clear folder" />}
          </div>
        </div>
        <div className="np-actions">
          <Button type="button" variant="ghost" onClick={p.onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!ok}>{p.project ? 'Save' : 'Create project'}</Button>
        </div>
      </form>
    </Modal>
  )
}
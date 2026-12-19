import { useEffect, useState } from 'react'
import { FolderOpen, X } from 'lucide-react'
import { Button, Modal, TextArea, TextField } from '../common'
import { api } from '../../lib/api'
import type { Project } from '../../lib/types'
import { useT } from '../../lib/i18n/useT'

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
  const t = useT()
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
    <Modal open={p.open} onClose={p.onClose} title={p.project ? t('project.edit') : t('project.new')} width={520}>
      <form
        className="np"
        onSubmit={(e) => { e.preventDefault(); save() }}
      >
        <TextField label={t('project.name')} data-autofocus value={name} onValueChange={setName} placeholder={t('shell.newProject.namePlaceholder')} maxLength={80} />
        <TextArea
          label={t('project.instructions')}
          hint={t('project.instructionsHint')}
          rows={5}
          value={instructions}
          onValueChange={setInstructions}
          placeholder={t('project.instructionsPlaceholder')}
        />
        <div className="np-folder">
          <div className="np-folder-label">{t('project.folder')} <span className="nb-muted">{t('project.optional')}</span></div>
          <div className="np-folder-row">
            <span className="np-folder-path nb-truncate">{path || t('project.noFolderLinked')}</span>
            <Button type="button" size="sm" icon={<FolderOpen size={14} />} onClick={async () => { const d = await api.pickFolder(); if (d) setPath(d) }}>
              {t('project.choose')}
            </Button>
            {path && <Button type="button" size="sm" variant="ghost" icon={<X size={14} />} onClick={() => setPath('')} aria-label={t('project.clearFolder')} />}
          </div>
        </div>
        <div className="np-actions">
          <Button type="button" variant="ghost" onClick={p.onClose}>{t('project.cancel')}</Button>
          <Button type="submit" variant="primary" disabled={!ok}>{p.project ? t('project.save') : t('project.create')}</Button>
        </div>
      </form>
    </Modal>
  )
}
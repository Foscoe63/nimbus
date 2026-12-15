import { useEffect, useState } from 'react'
import { LayoutTemplate, Trash2 } from 'lucide-react'
import { Badge, Button, IconButton, Modal, TextField } from '../common'
import type { ArtifactInfo, ArtifactTemplateInfo } from '../../lib/types'
import { ARTIFACT_CREATE_ORDER, ARTIFACT_KIND_META } from './artifactMeta'

export interface ManageTemplatesModalProps {
  open: boolean
  templates: ArtifactTemplateInfo[]
  /** When set (opened from an artifact), offers to save that artifact as a template. */
  artifact: ArtifactInfo | null
  onClose(): void
  onDelete(id: string): void
  onSaveAsTemplate(artifactId: string, name: string): void
}

export function ManageTemplatesModal(p: ManageTemplatesModalProps) {
  const [name, setName] = useState('')
  useEffect(() => {
    if (p.open) setName(p.artifact?.title || '')
  }, [p.open, p.artifact])

  const save = (): void => {
    const n = name.trim()
    if (p.artifact && n) p.onSaveAsTemplate(p.artifact.id, n)
  }

  return (
    <Modal open={p.open} onClose={p.onClose} title="Manage templates" width={540}>
      <div className="mt">
        {p.artifact && (
          <div className="mt-save">
            <TextField label={'Save “' + p.artifact.title + '” as template'} value={name} onValueChange={setName} placeholder="Template name" maxLength={120}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save() } }} />
            <Button size="sm" variant="primary" icon={<LayoutTemplate size={14} />} disabled={!name.trim()} onClick={save}>
              Save template
            </Button>
          </div>
        )}
        <div className="mt-list">
          {p.templates.length === 0 && (
            <p className="mt-empty">No templates yet. Save an artifact as a template to reuse it here.</p>
          )}
          {ARTIFACT_CREATE_ORDER.map((kind) => {
            const rows = p.templates.filter((t) => t.kind === kind)
            if (!rows.length) return null
            return (
              <div key={kind} className="mt-group">
                <h3 className="mt-kind-head">{ARTIFACT_KIND_META[kind].label}</h3>
                {rows.map((t) => (
                  <div key={t.id} className="mt-row">
                    <span className="mt-row-name nb-truncate">{t.name}</span>
                    {t.builtin ? <Badge variant="neutral">Built-in</Badge> : <Badge variant="accent">Custom</Badge>}
                    {!t.builtin && (
                      <IconButton label={'Delete template ' + t.name} icon={<Trash2 size={15} />} danger onClick={() => p.onDelete(t.id)} />
                    )}
                  </div>
                ))}
              </div>
            )
          })}
        </div>
        <div className="np-actions">
          <Button variant="ghost" onClick={p.onClose}>Done</Button>
        </div>
      </div>
    </Modal>
  )
}
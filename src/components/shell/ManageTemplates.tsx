import { useEffect, useState } from 'react'
import { LayoutTemplate, Trash2 } from 'lucide-react'
import { Badge, Button, IconButton, Modal, TextField } from '../common'
import type { ArtifactInfo, ArtifactTemplateInfo } from '../../lib/types'
import { ARTIFACT_CREATE_ORDER, ARTIFACT_KIND_META } from './artifactMeta'
import { useT } from '../../lib/i18n/useT'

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
  const t = useT()
  const [name, setName] = useState('')
  useEffect(() => {
    if (p.open) setName(p.artifact?.title || '')
  }, [p.open, p.artifact])

  const save = (): void => {
    const n = name.trim()
    if (p.artifact && n) p.onSaveAsTemplate(p.artifact.id, n)
  }

  return (
    <Modal open={p.open} onClose={p.onClose} title={t('templates.manage')} width={540}>
      <div className="mt">
        {p.artifact && (
          <div className="mt-save">
            <TextField label={t('templates.saveAs', { title: p.artifact.title })} value={name} onValueChange={setName} placeholder={t('templates.namePlaceholder')} maxLength={120}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save() } }} />
            <Button size="sm" variant="primary" icon={<LayoutTemplate size={14} />} disabled={!name.trim()} onClick={save}>
              {t('templates.save')}
            </Button>
          </div>
        )}
        <div className="mt-list">
          {p.templates.length === 0 && (
            <p className="mt-empty">{t('templates.empty')}</p>
          )}
          {ARTIFACT_CREATE_ORDER.map((kind) => {
            const rows = p.templates.filter((t) => t.kind === kind)
            if (!rows.length) return null
            return (
              <div key={kind} className="mt-group">
                <h3 className="mt-kind-head">{ARTIFACT_KIND_META[kind].label}</h3>
                {rows.map((tpl) => (
                  <div key={tpl.id} className="mt-row">
                    <span className="mt-row-name nb-truncate">{tpl.name}</span>
                    {tpl.builtin ? <Badge variant="neutral">{t('templates.builtin')}</Badge> : <Badge variant="accent">{t('templates.custom')}</Badge>}
                    {!tpl.builtin && (
                      <IconButton label={t('templates.deleteAria', { name: tpl.name })} icon={<Trash2 size={15} />} danger onClick={() => p.onDelete(tpl.id)} />
                    )}
                  </div>
                ))}
              </div>
            )
          })}
        </div>
        <div className="np-actions">
          <Button variant="ghost" onClick={p.onClose}>{t('templates.done')}</Button>
        </div>
      </div>
    </Modal>
  )
}
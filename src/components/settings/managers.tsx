import { useState } from 'react'
import { Folder, FolderOpen, Globe, Plus, X } from 'lucide-react'
import { Button, EmptyState, IconButton, Modal, TextField, toast } from '../common'
import { api } from '../../lib/api'
import { basename, type PageCtx } from './kit'
import { useT } from '../../lib/i18n/useT'

/* Two small list managers opened from Code, Capabilities and Desktop app. */

export function TrustedFoldersModal({ open, onClose, ctx }: { open: boolean; onClose(): void; ctx: PageCtx }) {
  const t = useT()
  const list = ctx.config.code.trustedFolders
  const add = async () => {
    try {
      const p = await api.pickFolder()
      if (!p) return
      if (list.includes(p)) { toast({ title: t('settings.managers.alreadyTrusted'), body: p }); return }
      ctx.patch('code.trustedFolders', [...list, p])
    } catch (e) {
      toast({ title: t('settings.managers.couldNotOpenFolderPicker'), kind: 'error' })
    }
  }
  return (
    <Modal open={open} onClose={onClose} title={t('settings.managers.trustedFolders')} width={560} bodyScroll>
      <div className="st-mgr">
        <p className="st-mgr-intro">{t('settings.managers.nimbusCanReadAndChange')}{' '}</p>
        {list.length === 0 ? (
          <EmptyState compact icon={<Folder size={22} />} title={t('settings.managers.noTrustedFoldersYet')} description={t('settings.managers.addAProjectFolderYou')} />
        ) : (
          <ul className="st-mgr-list">
            {list.map((p) => (
              <li key={p} className="st-mgr-item">
                <Folder size={16} className="st-mgr-icon" />
                <div className="st-mgr-text">
                  <div className="st-mgr-name">{basename(p)}</div>
                  <div className="st-mgr-sub" title={p}>{p}</div>
                </div>
                <IconButton label={t('settings.managers.showInFinder')} icon={<FolderOpen size={15} />} onClick={() => void api.revealPath(p).catch(() => toast({ title: t('settings.managers.folderNotFound'), body: p, kind: 'warning' }))} />
                <IconButton label={t('settings.managers.remove')} icon={<X size={15} />} danger onClick={() => ctx.patch('code.trustedFolders', list.filter((x) => x !== p))} />
              </li>
            ))}
          </ul>
        )}
        <div className="st-mgr-foot">
          <Button variant="primary" icon={<Plus size={14} />} onClick={add}>{t('settings.managers.addFolder')}</Button>
          <Button onClick={onClose}>{t('settings.managers.done')}</Button>
        </div>
      </div>
    </Modal>
  )
}

/** "example.com", "https://docs.example.com/x" or "*.example.com" → "docs.example.com"; null if not a host. */
export function normalizeSite(input: string): string | null {
  let t = input.trim().toLowerCase()
  t = t.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
  t = t.split(/[/?#]/)[0].replace(/:\d+$/, '')
  if (!/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(t)) return null
  return t
}

export function AllowedSitesModal({ open, onClose, ctx }: { open: boolean; onClose(): void; ctx: PageCtx }) {
  const t = useT()
  const list = ctx.config.capabilities.allowedSites
  const [draft, setDraft] = useState('')
  const [err, setErr] = useState('')
  const add = () => {
    const host = normalizeSite(draft)
    if (!host) { setErr(t('settings.managers.enterSiteLike')); return }
    if (list.includes(host)) { setErr(t('settings.managers.siteAlreadyListed')); return }
    ctx.patch('capabilities.allowedSites', [...list, host])
    setDraft('')
    setErr('')
  }
  return (
    <Modal open={open} onClose={onClose} title={t('settings.managers.allowedWebsites')} width={520} bodyScroll>
      <div className="st-mgr">
        <p className="st-mgr-intro">{t('settings.managers.whenThisListHasSites')}{' '}</p>
        <div className="st-mgr-add">
          <TextField
            data-autofocus
            value={draft}
            placeholder={t('settings.managers.sitePlaceholder')}
            leading={<Globe size={15} />}
            error={err || undefined}
            onValueChange={(v) => { setDraft(v); setErr('') }}
            onKeyDown={(e) => { if (e.key === 'Enter') add() }}
          />
          <Button variant="primary" onClick={add} disabled={!draft.trim()}>{t('settings.managers.add')}</Button>
        </div>
        {list.length === 0 ? (
          <EmptyState compact icon={<Globe size={22} />} title={t('settings.managers.anyWebsite')} description={t('settings.managers.noRestrictionsAreSet')} />
        ) : (
          <ul className="st-mgr-list">
            {list.map((s) => (
              <li key={s} className="st-mgr-item">
                <Globe size={16} className="st-mgr-icon" />
                <div className="st-mgr-text"><div className="st-mgr-name">{s}</div></div>
                <IconButton label={t('settings.managers.removeSite', { site: s })} icon={<X size={15} />} danger onClick={() => ctx.patch('capabilities.allowedSites', list.filter((x) => x !== s))} />
              </li>
            ))}
          </ul>
        )}
        <div className="st-mgr-foot"><Button onClick={onClose}>{t('settings.managers.done')}</Button></div>
      </div>
    </Modal>
  )
}

export function siteSummary(list: string[], t: (key: string, params?: Record<string, string | number>) => string): string {
  if (!list.length) return t('settings.managers.anyWebsite')
  if (list.length <= 2) return list.join(', ')
  return list.slice(0, 2).join(', ') + t('settings.managers.moreSuffix', { count: list.length - 2 })
}

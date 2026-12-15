import { useState } from 'react'
import { Folder, FolderOpen, Globe, Plus, X } from 'lucide-react'
import { Button, EmptyState, IconButton, Modal, TextField, toast } from '../common'
import { api } from '../../lib/api'
import { basename, type PageCtx } from './kit'

/* Two small list managers opened from Code, Capabilities and Desktop app. */

export function TrustedFoldersModal({ open, onClose, ctx }: { open: boolean; onClose(): void; ctx: PageCtx }) {
  const list = ctx.config.code.trustedFolders
  const add = async () => {
    try {
      const p = await api.pickFolder()
      if (!p) return
      if (list.includes(p)) { toast({ title: 'Already trusted', body: p }); return }
      ctx.patch('code.trustedFolders', [...list, p])
    } catch (e) {
      toast({ title: 'Could not open the folder picker', kind: 'error' })
    }
  }
  return (
    <Modal open={open} onClose={onClose} title="Trusted folders" width={560} bodyScroll>
      <div className="st-mgr">
        <p className="st-mgr-intro">
          Nimbus can read and change files inside a trusted folder (and the folders inside it) without asking each time
          when a Code session runs in Auto mode. Folders outside this list still ask first.
        </p>
        {list.length === 0 ? (
          <EmptyState compact icon={<Folder size={22} />} title="No trusted folders yet" description="Add a project folder you work in often." />
        ) : (
          <ul className="st-mgr-list">
            {list.map((p) => (
              <li key={p} className="st-mgr-item">
                <Folder size={16} className="st-mgr-icon" />
                <div className="st-mgr-text">
                  <div className="st-mgr-name">{basename(p)}</div>
                  <div className="st-mgr-sub" title={p}>{p}</div>
                </div>
                <IconButton label="Show in Finder" icon={<FolderOpen size={15} />} onClick={() => void api.revealPath(p).catch(() => toast({ title: 'Folder not found', body: p, kind: 'warning' }))} />
                <IconButton label="Remove" icon={<X size={15} />} danger onClick={() => ctx.patch('code.trustedFolders', list.filter((x) => x !== p))} />
              </li>
            ))}
          </ul>
        )}
        <div className="st-mgr-foot">
          <Button variant="primary" icon={<Plus size={14} />} onClick={add}>Add folder…</Button>
          <Button onClick={onClose}>Done</Button>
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
  const list = ctx.config.capabilities.allowedSites
  const [draft, setDraft] = useState('')
  const [err, setErr] = useState('')
  const add = () => {
    const host = normalizeSite(draft)
    if (!host) { setErr('Enter a site like example.com or *.example.com'); return }
    if (list.includes(host)) { setErr('That site is already on the list'); return }
    ctx.patch('capabilities.allowedSites', [...list, host])
    setDraft('')
    setErr('')
  }
  return (
    <Modal open={open} onClose={onClose} title="Allowed websites" width={520} bodyScroll>
      <div className="st-mgr">
        <p className="st-mgr-intro">
          When this list has sites on it, Nimbus's web tools only fetch from those sites. An empty list means any website is allowed.
        </p>
        <div className="st-mgr-add">
          <TextField
            data-autofocus
            value={draft}
            placeholder="example.com"
            leading={<Globe size={15} />}
            error={err || undefined}
            onValueChange={(v) => { setDraft(v); setErr('') }}
            onKeyDown={(e) => { if (e.key === 'Enter') add() }}
          />
          <Button variant="primary" onClick={add} disabled={!draft.trim()}>Add</Button>
        </div>
        {list.length === 0 ? (
          <EmptyState compact icon={<Globe size={22} />} title="Any website" description="No restrictions are set." />
        ) : (
          <ul className="st-mgr-list">
            {list.map((s) => (
              <li key={s} className="st-mgr-item">
                <Globe size={16} className="st-mgr-icon" />
                <div className="st-mgr-text"><div className="st-mgr-name">{s}</div></div>
                <IconButton label={'Remove ' + s} icon={<X size={15} />} danger onClick={() => ctx.patch('capabilities.allowedSites', list.filter((x) => x !== s))} />
              </li>
            ))}
          </ul>
        )}
        <div className="st-mgr-foot"><Button onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  )
}

export function siteSummary(list: string[]): string {
  if (!list.length) return 'Any website'
  if (list.length <= 2) return list.join(', ')
  return list.slice(0, 2).join(', ') + ' +' + (list.length - 2) + ' more'
}

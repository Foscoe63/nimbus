import { useCallback, useEffect, useState } from 'react'
import { Button, ConfirmDialog, TextField, Toggle } from '../../common'
import { api } from '../../../lib/api'
import type { ModInfo } from '../../../lib/types'
import { Dot, Notice, errMsg, type PageCtx } from '../kit'

export function ModsPage(_p: { ctx: PageCtx }) {
  const [list, setList] = useState<ModInfo[]>([])
  const [msg, setMsg] = useState('')
  const [newOpen, setNewOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [confirmEnable, setConfirmEnable] = useState<ModInfo | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<ModInfo | null>(null)
  const [confirmPort, setConfirmPort] = useState<ModInfo | null>(null)
  const [confirmMigrate, setConfirmMigrate] = useState<ModInfo | null>(null)

  const load = useCallback(async (): Promise<void> => {
    try { setList(await api.modsList()) } catch { /* keep last */ }
  }, [])
  useEffect(() => {
    void load()
    const off = api.onModsDirty(() => { void load() })
    return off
  }, [load])

  const setMsgFrom = (r: any, okMsg: string): void => {
    if (!r) return
    setMsg(r.error ? String(r.error) : okMsg)
  }

  const toggle = async (m: ModInfo, on: boolean): Promise<void> => {
    if (on) { setConfirmEnable(m); return }
    const r = await api.modsSetEnabled(m.name, false)
    if (r?.error) setMsg(String(r.error))
    await load()
  }
  const doEnable = async (): Promise<void> => {
    const m = confirmEnable
    setConfirmEnable(null)
    if (!m) return
    const r = await api.modsSetEnabled(m.name, true)
    if (r?.error) setMsg(String(r.error) + (r.status === 'failed' ? ' — check the mod’s card for the load error.' : ''))
    await load()
  }
  const doDelete = async (): Promise<void> => {
    const m = confirmDelete
    setConfirmDelete(null)
    if (!m) return
    try {
      const r = await api.modsRemove(m.name)
      setMsgFrom(r, `${m.name} deleted.`)
    } catch (e) { setMsg(errMsg(e)) }
    await load()
  }
  const doPort = async (): Promise<void> => {
    const m = confirmPort
    setConfirmPort(null)
    if (!m) return
    try {
      const r = await api.modsPort(m.name)
      setMsgFrom(r, (r as any)?.unchanged ? `${m.name} is already in Nimbus’s mods folder.` : `Ported “${m.name}” to ~/.nimbus/mods — it now runs as your copy: edit hooks/register.tsx there, then Reload.`)
    } catch (e) { setMsg(errMsg(e)) }
    await load()
  }
  const doMigrate = async (): Promise<void> => {
    const m = confirmMigrate
    setConfirmMigrate(null)
    if (!m) return
    try {
      const r = await api.modsMigrate(m.name)
      const n = Array.isArray((r as any)?.changedFiles) ? (r as any).changedFiles.length : 0
      setMsgFrom(r, (r as any)?.unchanged ? `${m.name} is already in native Nimbus form.` : `Migrated “${m.name}” to native Nimbus form (${n} file${n === 1 ? '' : 's'} rewritten) — it now runs from ${r.root} with no Claude Code files involved.`)
    } catch (e) { setMsg(errMsg(e)) }
    await load()
  }
  const create = async (): Promise<void> => {
    try {
      const r = await api.modsCreate({ name: newName, description: newDesc })
      if (r?.error) { setMsg(String(r.error)); return }
      setNewOpen(false); setNewName(''); setNewDesc('')
      setMsg(`Created ${r.name} in ${r.root} — edit hooks/register.tsx, then turn it on below.`)
      await load()
    } catch (e) { setMsg(errMsg(e)) }
  }

  return (
    <div className="st-page">
      <p className="st-mod-intro">
        Mods add panels, status bars, commands and helpers around your chats. They use the same format as
        Claude Code mods, so mods installed there appear here too. Type <code>/mods</code> in a chat to open the switchboard.
      </p>
      <Notice>
        <strong>Mods are programs.</strong> A mod you turn on can read and write files, run commands and see your
        conversations, with your permissions. Turn on only mods you trust.
      </Notice>
      <div className="st-mod-actions">
        <Button variant="primary" size="md" onClick={() => setNewOpen((v) => !v)}>New mod…</Button>
        <Button variant="default" size="md" onClick={() => { void (async () => {
          try {
            const r = await api.modsPickInstall()
            if (!r) return
            setMsgFrom(r, (r as any).unchanged ? `${r.name} is already installed.` : `${r.name} ${(r as any).replaced ? 'updated' : 'installed'} — turn it on below.`)
            await load()
          } catch (e) { setMsg(errMsg(e)) }
        })() }}>Install from folder or .zip…</Button>
        <Button variant="default" size="md" onClick={() => void load()}>Refresh</Button>
      </div>
      {newOpen && (
        <div className="st-mod-new">
          <TextField label="Mod name" placeholder="my-mod" value={newName} onChange={(e) => setNewName(e.target.value)} data-autofocus />
          <TextField label="Description" placeholder="What does this mod do?" value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
          <div className="st-mod-new-actions">
            <Button variant="default" size="md" onClick={() => setNewOpen(false)}>Cancel</Button>
            <Button variant="primary" size="md" onClick={() => void create()}>Create mod</Button>
          </div>
          <p className="st-hint">Creates <code>~/.nimbus/mods/&lt;name&gt;/</code> with a native <code>plugin.json</code>, <code>hooks/hooks.json</code> and a starter <code>hooks/register.tsx</code> (importing the engine as <code>'nimbus'</code>). Or ask Nimbus to build you a mod — it will write the folder for you.</p>
        </div>
      )}
      {msg && <div className="st-mod-msg" role="status">{msg}</div>}
      <div className="st-cards">
        {!list.length && (
          <p className="st-hint">
            No mods found. Use “Install from folder or .zip…” (mods are kept in <code>~/.nimbus/mods</code>), create one above,
            or install one in Claude Code — it will appear here too, and <strong>Port to Nimbus…</strong> copies it into your own folder to edit.
          </p>
        )}
        {list.map((m) => (
          <div className="st-card st-mod-card" key={m.name} data-testid="mod-card" data-mod-name={m.name}>
            <div className="st-mod-head">
              <Dot tone={m.status === 'running' ? 'ok' : m.status === 'failed' ? 'error' : 'idle'} />
              <span className="st-mod-name">{m.name}</span>
              {m.version ? <span className="st-mod-badge">v{m.version}</span> : null}
              <span className="st-mod-badge">{m.source}</span>
              <span className="st-spacer" />
              <Toggle
                checked={m.enabled}
                label={`Turn ${m.name} ${m.enabled ? 'off' : 'on'}`}
                onChange={(on) => void toggle(m, on)}
              />
            </div>
            {m.description && <div className="st-prov-desc st-mod-desc">{m.description}</div>}
            {m.error && <div className="st-error">{String(m.error).split('\n')[0]}</div>}
            <div className="st-faint st-mod-status">{m.enabled ? (m.status === 'running' ? `running · ${m.hooks} hooks` : m.status) : 'off'}</div>
            <div className="st-prov-actions">
              {m.enabled && (
                <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => { void (async () => {
                  try { const r = await api.modsReload(m.name); setMsgFrom(r, `${m.name} reloaded.`); await load() } catch (e) { setMsg(errMsg(e)) }
                })() }}>Reload</button>
              )}
              <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => { void api.modsReveal(m.name) }}>Show folder</button>
              <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => { void (async () => {
                try { const r = await api.modsExport(m.name); if (r) setMsgFrom(r, `Saved ${r.file}`) } catch (e) { setMsg(errMsg(e)) }
              })() }}>Export .zip</button>
              <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => { void (async () => {
                try {
                  const r = await api.modsPublish(m.name); if (!r || (r as any).cancelled) return
                  setMsgFrom(r, `Published ${m.name} to ${(r as any).marketName}${(r as any).replaced ? ' (replaced)' : ''}. In Claude Code: ${((r as any).install || []).join('  then  ')}`)
                } catch (e) { setMsg(errMsg(e)) }
              })() }}>Publish…</button>
              {m.source !== 'Nimbus' && (
                <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => setConfirmPort(m)}>Port to Nimbus…</button>
              )}
              {!m.native && (
                <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => setConfirmMigrate(m)}>Migrate to Nimbus…</button>
              )}
              {m.source === 'Nimbus' && (
                <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => setConfirmDelete(m)}>Delete</button>
              )}
            </div>
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={!!confirmEnable}
        title={`Turn on “${confirmEnable?.name}”?`}
        description={`${confirmEnable?.description || ''}\n\nMods are programs. This one can read and write files, run commands and see your conversations, with your permissions. Only turn on mods you trust.\n\nSource: ${confirmEnable?.source || ''}\n${confirmEnable?.root || ''}`}
        confirmLabel="Turn on"
        onConfirm={() => void doEnable()}
        onCancel={() => setConfirmEnable(null)}
      />
      <ConfirmDialog
        open={!!confirmDelete}
        title={`Delete “${confirmDelete?.name}”?`}
        description={`This deletes the folder:\n${confirmDelete?.root || ''}`}
        confirmLabel="Delete"
        danger
        onConfirm={() => void doDelete()}
        onCancel={() => setConfirmDelete(null)}
      />
      <ConfirmDialog
        open={!!confirmPort}
        title={`Port “${confirmPort?.name}” to Nimbus?`}
        description={`This copies the ${confirmPort?.source || ''} mod into Nimbus’s own mods folder (~/.nimbus/mods/${confirmPort?.name || ''}), so you can edit and delete your copy here. The original install is left untouched, and the copy runs unmodified — Nimbus maps the paths it computes to Nimbus’s folders.\n\nFrom:\n${confirmPort?.root || ''}`}
        confirmLabel="Port to Nimbus"
        onConfirm={() => void doPort()}
        onCancel={() => setConfirmPort(null)}
      />
      <ConfirmDialog
        open={!!confirmMigrate}
        title={`Migrate “${confirmMigrate?.name}” to Nimbus?`}
        description={confirmMigrate?.source === 'Nimbus'
          ? `This rewrites this copy in place into native Nimbus form: its manifest moves to plugin.json (marked “nimbus”: true), the engine import becomes 'nimbus', and every ~/.claude path the mod computes becomes ~/.nimbus. After this it runs standalone from ${confirmMigrate?.root || ''} — no Claude Code files involved, and Nimbus's path mapping for it stops. The mod's own logic and words are unchanged.\n\nTip: Export a .zip first if you want a backup of the current form.`
          : `This copies the ${confirmMigrate?.source || ''} mod into Nimbus’s own mods folder (~/.nimbus/mods/${confirmMigrate?.name || ''}) and rewrites the copy into native Nimbus form: manifest at plugin.json (marked “nimbus”: true), engine import 'nimbus', and every ~/.claude path becomes ~/.nimbus. The original install is left untouched, and the migrated copy runs standalone — no Claude Code files involved. The mod's own logic and words are unchanged.`}
        confirmLabel="Migrate to Nimbus"
        onConfirm={() => void doMigrate()}
        onCancel={() => setConfirmMigrate(null)}
      />
    </div>
  )
}
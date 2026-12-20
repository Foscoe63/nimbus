import { useCallback, useEffect, useState } from 'react'
import { Button, ConfirmDialog, TextField, Toggle } from '../../common'
import { api } from '../../../lib/api'
import type { ModInfo } from '../../../lib/types'
import { Dot, Notice, errMsg, type PageCtx } from '../kit'
import { useT } from '../../../lib/i18n/useT'

export function ModsPage(_p: { ctx: PageCtx }) {
  const t = useT()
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
    if (r?.error) setMsg(String(r.error) + (r.status === 'failed' ? t('mods.msg.loadErrorHint') : ''))
    await load()
  }
  const doDelete = async (): Promise<void> => {
    const m = confirmDelete
    setConfirmDelete(null)
    if (!m) return
    try {
      const r = await api.modsRemove(m.name)
      setMsgFrom(r, t('mods.msg.deleted', { name: m.name }))
    } catch (e) { setMsg(errMsg(e)) }
    await load()
  }
  const doPort = async (): Promise<void> => {
    const m = confirmPort
    setConfirmPort(null)
    if (!m) return
    try {
      const r = await api.modsPort(m.name)
      setMsgFrom(r, (r as any)?.unchanged ? t('mods.msg.portUnchanged', { name: m.name }) : t('mods.msg.ported', { name: m.name }))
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
      setMsgFrom(r, (r as any)?.unchanged ? t('mods.msg.migrateUnchanged', { name: m.name }) : (n === 1 ? t('mods.msg.migratedOne', { name: m.name, count: n, root: r.root ?? '' }) : t('mods.msg.migratedMany', { name: m.name, count: n, root: r.root ?? '' })))
    } catch (e) { setMsg(errMsg(e)) }
    await load()
  }
  const create = async (): Promise<void> => {
    try {
      const r = await api.modsCreate({ name: newName, description: newDesc })
      if (r?.error) { setMsg(String(r.error)); return }
      setNewOpen(false); setNewName(''); setNewDesc('')
      setMsg(t('mods.msg.created', { name: r.name ?? '', root: r.root ?? '' }))
      await load()
    } catch (e) { setMsg(errMsg(e)) }
  }

  return (
    <div className="st-page">
      <p className="st-mod-intro">
        {t('mods.introBefore')}<code>/mods</code>{t('mods.introAfter')}
      </p>
      <Notice>
        <strong>{t('mods.warningTitle')}</strong> {t('mods.warningBody')}
      </Notice>
      <div className="st-mod-actions">
        <Button variant="primary" size="md" onClick={() => setNewOpen((v) => !v)}>{t('mods.newMod')}</Button>
        <Button variant="default" size="md" onClick={() => { void (async () => {
          try {
            const r = await api.modsPickInstall()
            if (!r) return
            setMsgFrom(r, (r as any).unchanged ? t('mods.msg.alreadyInstalled', { name: r.name ?? '' }) : ((r as any).replaced ? t('mods.msg.updated', { name: r.name ?? '' }) : t('mods.msg.installed', { name: r.name ?? '' })))
            await load()
          } catch (e) { setMsg(errMsg(e)) }
        })() }}>{t('mods.installFrom')}</Button>
        <Button variant="default" size="md" onClick={() => void load()}>{t('mods.refresh')}</Button>
      </div>
      {newOpen && (
        <div className="st-mod-new">
          <TextField label={t('mods.form.name')} placeholder="my-mod" value={newName} onChange={(e) => setNewName(e.target.value)} data-autofocus />
          <TextField label={t('mods.form.description')} placeholder={t('mods.form.descriptionPlaceholder')} value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
          <div className="st-mod-new-actions">
            <Button variant="default" size="md" onClick={() => setNewOpen(false)}>{t('mods.form.cancel')}</Button>
            <Button variant="primary" size="md" onClick={() => void create()}>{t('mods.form.create')}</Button>
          </div>
          <p className="st-hint">{t('mods.newHintA')}<code>~/.nimbus/mods/&lt;name&gt;/</code>{t('mods.newHintB')}<code>plugin.json</code>, <code>hooks/hooks.json</code>{t('mods.newHintC')}<code>hooks/register.tsx</code>{t('mods.newHintD')}<code>'nimbus'</code>{t('mods.newHintE')}</p>
        </div>
      )}
      {msg && <div className="st-mod-msg" role="status">{msg}</div>}
      <div className="st-cards">
        {!list.length && (
          <p className="st-hint">
            {t('mods.emptyA')}<code>~/.nimbus/mods</code>{t('mods.emptyB')}<strong>{t('mods.portToNimbus')}</strong>{t('mods.emptyC')}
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
                label={m.enabled ? t('mods.turnOffName', { name: m.name }) : t('mods.turnOnName', { name: m.name })}
                onChange={(on) => void toggle(m, on)}
              />
            </div>
            {m.description && <div className="st-prov-desc st-mod-desc">{m.description}</div>}
            {m.error && <div className="st-error">{String(m.error).split('\n')[0]}</div>}
            <div className="st-faint st-mod-status">{m.enabled ? (m.status === 'running' ? t('mods.statusRunning', { count: m.hooks }) : m.status) : t('mods.off')}</div>
            <div className="st-prov-actions">
              {m.enabled && (
                <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => { void (async () => {
                  try { const r = await api.modsReload(m.name); setMsgFrom(r, t('mods.msg.reloaded', { name: m.name })); await load() } catch (e) { setMsg(errMsg(e)) }
                })() }}>{t('mods.reload')}</button>
              )}
              <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => { void (async () => {
                try { const r = await api.modsReveal(m.name); if (r?.error) setMsg(String(r.error)) } catch (e) { setMsg(errMsg(e)) }
              })() }}>{t('mods.showFolder')}</button>
              <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => { void (async () => {
                try { const r = await api.modsExport(m.name); if (r) setMsgFrom(r, t('mods.msg.saved', { file: r.file ?? '' })) } catch (e) { setMsg(errMsg(e)) }
              })() }}>{t('mods.exportZip')}</button>
              <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => { void (async () => {
                try {
                  const r = await api.modsPublish(m.name); if (!r || (r as any).cancelled) return
                  setMsgFrom(r, t('mods.msg.published', { name: m.name, market: (r as any).marketName, replaced: (r as any).replaced ? t('mods.msg.replaced') : '', steps: ((r as any).install || []).join('  then  ') }))
                } catch (e) { setMsg(errMsg(e)) }
              })() }}>{t('mods.publish')}</button>
              {m.source !== 'Nimbus' && (
                <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => setConfirmPort(m)}>{t('mods.portToNimbus')}</button>
              )}
              {!m.native && (
                <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => setConfirmMigrate(m)}>{t('mods.migrateToNimbus')}</button>
              )}
              {m.source === 'Nimbus' && (
                <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => setConfirmDelete(m)}>{t('mods.delete')}</button>
              )}
            </div>
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={!!confirmEnable}
        title={t('mods.confirm.enableTitle', { name: confirmEnable?.name || '' })}
        description={`${confirmEnable?.description || ''}\n\n${t('mods.confirm.enableWarning')}\n\n${t('mods.confirm.enableSource', { source: confirmEnable?.source || '', root: confirmEnable?.root || '' })}`}
        confirmLabel={t('mods.confirm.turnOn')}
        onConfirm={() => void doEnable()}
        onCancel={() => setConfirmEnable(null)}
      />
      <ConfirmDialog
        open={!!confirmDelete}
        title={t('mods.confirm.deleteTitle', { name: confirmDelete?.name || '' })}
        description={t('mods.confirm.deleteDesc', { root: confirmDelete?.root || '' })}
        confirmLabel={t('mods.confirm.delete')}
        danger
        onConfirm={() => void doDelete()}
        onCancel={() => setConfirmDelete(null)}
      />
      <ConfirmDialog
        open={!!confirmPort}
        title={t('mods.confirm.portTitle', { name: confirmPort?.name || '' })}
        description={t('mods.confirm.portDesc', { source: confirmPort?.source || '', name: confirmPort?.name || '', root: confirmPort?.root || '' })}
        confirmLabel={t('mods.confirm.port')}
        onConfirm={() => void doPort()}
        onCancel={() => setConfirmPort(null)}
      />
      <ConfirmDialog
        open={!!confirmMigrate}
        title={t('mods.confirm.migrateTitle', { name: confirmMigrate?.name || '' })}
        description={confirmMigrate?.source === 'Nimbus'
          ? t('mods.confirm.migrateDescNative', { root: confirmMigrate?.root || '' })
          : t('mods.confirm.migrateDescCopy', { source: confirmMigrate?.source || '', name: confirmMigrate?.name || '' })}
        confirmLabel={t('mods.confirm.migrate')}
        onConfirm={() => void doMigrate()}
        onCancel={() => setConfirmMigrate(null)}
      />
    </div>
  )
}
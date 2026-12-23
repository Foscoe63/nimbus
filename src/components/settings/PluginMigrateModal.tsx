import { useEffect, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import type { PluginCheck, PluginCheckItem, PluginMigration } from '../../../shared/types'
import { Button, Modal, Spinner, TextField, toast } from '../common'
import { api } from '../../lib/api'
import { useT } from '../../lib/i18n/useT'
import { errMsg } from './kit'

const GROUPS: Array<{ status: PluginCheckItem['status']; label: string; color: string }> = [
  { status: 'works', label: 'plugins.migrate.works', color: '#0e9384' },
  { status: 'converts', label: 'plugins.migrate.converts', color: '#4f7cff' },
  { status: 'partial', label: 'plugins.migrate.partial', color: '#d97706' },
  { status: 'no', label: 'plugins.migrate.no', color: '#d92d20' }
]

function Report({ check }: { check: PluginCheck }) {
  const t = useT()
  if (!check.items.length) return <p className="st-faint">{t('plugins.migrate.nothing')}</p>
  return (
    <>
      {GROUPS.map((g) => {
        const items = check.items.filter((i) => i.status === g.status)
        return items.length > 0 && (
          <section key={g.status} aria-label={t(g.label)}>
            <div className="st-mig-head"><span className="st-mig-dot" style={{ background: g.color }} aria-hidden />{t(g.label)}<span className="st-faint">{items.length}</span></div>
            <ul className="st-mig-list">
              {items.map((i, n) => (
                <li key={n}>
                  <span className="st-faint">{t('plugins.migrate.kind.' + i.kind)}</span> <span className="st-mig-name">{i.name}</span>
                  {i.notes.map((x, k) => <div key={k} className="st-mig-note">{t('plugins.migrate.note.' + x.code, { x: x.arg ?? '' })}</div>)}
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </>
  )
}

/** Check a plugin made for Claude or OpenCode, migrate a copy, then decide whether to turn it on. */
export function PluginMigrateModal({ initial, onClose, onChanged }: { initial: string; onClose(): void; onChanged(): void }) {
  const t = useT()
  const [target, setTarget] = useState(initial)
  const [busy, setBusy] = useState<'' | 'check' | 'migrate' | 'enable'>('')
  const [check, setCheck] = useState<PluginCheck | null>(null)
  const [done, setDone] = useState<PluginMigration | null>(null)
  const [err, setErr] = useState('')

  const run = async (kind: 'check' | 'migrate' | 'enable', fn: () => Promise<void>): Promise<void> => {
    setBusy(kind); setErr('')
    try { await fn() } catch (e) { setErr(errMsg(e)) } finally { setBusy('') }
  }
  const doCheck = (what: string): void => { if (what.trim()) void run('check', async () => { setCheck(null); setCheck(await api.pluginCheck(what.trim())) }) }
  const doMigrate = (): void => void run('migrate', async () => { setDone(await api.pluginMigrate(target.trim())); onChanged() })
  const turnOn = (): void => void run('enable', async () => {
    if (!done) return
    const all = await api.pluginsList()
    // the copy replaces the original, or its hooks would run twice
    await api.pluginsSetEnabled([...all.filter((p) => p.enabled && p.path !== target.trim()).map((p) => p.id), done.id])
    toast({ title: t('plugins.migrate.isOn', { name: done.name }), kind: 'success' })
    onChanged()
    onClose()
  })
  useEffect(() => { doCheck(initial) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const usable = !!check?.items.some((i) => i.status !== 'no')
  return (
    <Modal open onClose={onClose} title={t('plugins.migrate.title')} width={620} bodyScroll>
      <div className="st-mig">
        {done ? (
          <>
            <p className="st-mig-intro" role="status">{t('plugins.migrate.done', { name: done.name })}</p>
            {done.changes.length > 0 && (
              <section aria-label={t('plugins.migrate.changes')}>
                <div className="st-mig-head">{t('plugins.migrate.changes')}</div>
                <ul className="st-mig-list">{done.changes.map((c) => <li key={c} className="st-mig-file">{c}</li>)}</ul>
              </section>
            )}
            <Report check={{ ...done.check, items: done.check.items.filter((i) => i.status === 'partial' || i.status === 'no') }} />
          </>
        ) : (
          <>
            <p className="st-mig-intro">{t('plugins.migrate.intro')}</p>
            <form className="st-mig-form" onSubmit={(e) => { e.preventDefault(); doCheck(target) }}>
              <TextField label={t('plugins.migrate.field')} value={target} disabled={!!busy} autoComplete="off" spellCheck={false} onValueChange={(v) => { setTarget(v); setCheck(null) }} />
              <Button icon={<FolderOpen size={14} />} disabled={!!busy} onClick={() => void api.pickFolder().then((p) => { if (p) { setTarget(p); doCheck(p) } })}>{t('plugins.migrate.browse')}</Button>
              <Button type="submit" disabled={!!busy || !target.trim()}>{t('plugins.migrate.check')}</Button>
            </form>
            {busy === 'check' && <div className="st-loading"><Spinner size={16} /> {t('plugins.migrate.checking')}</div>}
            {check && <Report check={check} />}
          </>
        )}
        {err && <div className="st-error" role="alert">{err}</div>}
        <div className="st-mig-foot">
          <Button onClick={onClose} disabled={busy === 'migrate' || busy === 'enable'}>{done ? t('plugins.migrate.leaveOff') : t('ext.cancel')}</Button>
          {done
            ? <><Button icon={<FolderOpen size={14} />} onClick={() => void api.revealPath(done.path).catch(() => undefined)}>{t('plugins.plugin.showInFinder')}</Button><Button variant="primary" disabled={!!busy} onClick={turnOn}>{t('plugins.migrate.turnOn')}</Button></>
            : <Button variant="primary" disabled={!!busy || !usable} onClick={doMigrate}>{busy === 'migrate' ? t('plugins.migrate.migrating') : t('plugins.migrate.migrate')}</Button>}
        </div>
      </div>
    </Modal>
  )
}

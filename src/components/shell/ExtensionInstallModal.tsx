import { useEffect, useState } from 'react'
import type { ExtensionInstallRequest } from '../../../shared/types'
import { api } from '../../lib/api'
import { Button, Modal, TextField, toast } from '../common'
import { getT } from '../../lib/i18n'
import { useT } from '../../lib/i18n/useT'

export function ExtensionInstallModal() {
  const t = useT()
  const [req, setReq] = useState<ExtensionInstallRequest | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const show = (r: ExtensionInstallRequest | null): void => {
      if (!r || !r.id) return
      setReq((cur) => {
        if (cur && cur.id === r.id) return cur
        const init: Record<string, string> = {}
        for (const f of r.userConfig || []) init[f.key] = f.default ?? ''
        setValues(init)
        setErr(null)
        return r
      })
    }
    void api.extensionPendingRequest().then((r) => { if (alive) show(r) }).catch(() => undefined)
    const off = api.onExtensionInstallRequest((r) => show(r))
    return () => { alive = false; off() }
  }, [])

  const close = (): void => {
    if (req) void api.extensionCancelInstall(req.id).catch(() => undefined)
    setReq(null)
    setBusy(false)
    setErr(null)
  }
  const install = async (): Promise<void> => {
    if (!req || busy) return
    setBusy(true); setErr(null)
    try {
      const r = await api.extensionConfirmInstall(req.id, values)
      const tr = getT()
      toast({ title: tr('ext.installed'), body: r.name + (r.servers ? (r.servers === 1 ? tr('ext.serversAddedOne', { count: r.servers }) : tr('ext.serversAddedMany', { count: r.servers })) : ''), kind: 'success', duration: 5000 })
      setReq(null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally { setBusy(false) }
  }

  if (!req) return null
  return (
    <Modal open={!!req} onClose={close} title={t('ext.installTitle', { name: req.name })} width={560} bodyScroll>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p className="st-mgr-intro" style={{ margin: 0 }}>
          {req.kind === 'nimbus' ? t('ext.installIntroNimbus') : t('ext.installIntroDesktop')}
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 12px', fontSize: 13 }}>
          {req.version && <><span className="nb-muted">{t('ext.version')}</span><span>{req.version}</span></>}
          {req.author && <><span className="nb-muted">{t('ext.author')}</span><span>{req.author}</span></>}
          <span className="nb-muted">{t('ext.file')}</span><span className="nb-truncate" title={req.filePath}>{req.filePath}</span>
          <span className="nb-muted">SHA-256</span><span title={req.sha256} style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{req.sha256.slice(0, 24)}…</span>
          {req.serverNames.length > 0 && <><span className="nb-muted">{t('ext.mcpServers')}</span><span>{req.serverNames.join(', ')}</span></>}
        </div>
        {req.description && <p style={{ margin: 0, fontSize: 13 }}>{req.description}</p>}
        {(req.userConfig || []).length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="nb-field-label">{t('ext.configuration')}</div>
            {(req.userConfig || []).map((f) => (
              <TextField
                key={f.key}
                label={(f.title || f.key) + (f.required ? ' *' : '')}
                hint={f.description}
                type={f.sensitive ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                mono={f.sensitive || f.type === 'directory' || f.type === 'file'}
                value={values[f.key] ?? ''}
                onValueChange={(v) => setValues((cur) => ({ ...cur, [f.key]: v }))}
              />
            ))}
          </div>
        )}
        {err && <div className="st-error" role="alert">{err}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
          <Button onClick={close} disabled={busy}>{t('ext.cancel')}</Button>
          <Button variant="primary" onClick={() => void install()} disabled={busy}>{busy ? t('ext.installing') : t('ext.install')}</Button>
        </div>
      </div>
    </Modal>
  )
}

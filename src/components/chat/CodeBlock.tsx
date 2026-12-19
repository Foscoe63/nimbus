import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, Eye } from 'lucide-react'
import { Modal, Tabs } from '../common'
import { copyText } from './util'
import { useT } from '../../lib/i18n/useT'

/** Whether html / svg blocks get a Preview button (Settings > Capabilities > Artifacts). */
export const ArtifactsContext = createContext<boolean>(false)

const PREVIEWABLE = new Set(['html', 'svg', 'xml'])

function previewDoc(lang: string, code: string): string {
  const looksSvg = lang === 'svg' || /^\s*<svg[\s>]/i.test(code)
  if (looksSvg) {
    return '<!doctype html><meta charset="utf-8"><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#fff">' + code + '</body>'
  }
  return /<html[\s>]/i.test(code) ? code : '<!doctype html><meta charset="utf-8"><body style="font-family:system-ui,sans-serif;margin:16px">' + code + '</body>'
}

export function CodeBlock({ lang, code, children }: { lang?: string; code: string; children: ReactNode }) {
  const t = useT()
  const artifacts = useContext(ArtifactsContext)
  const [copied, setCopied] = useState(false)
  const [preview, setPreview] = useState(false)
  const [tab, setTab] = useState<'preview' | 'code'>('preview')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  const l = (lang || '').toLowerCase()
  const canPreview = artifacts && (PREVIEWABLE.has(l) && (l !== 'xml' || /^\s*<svg[\s>]/i.test(code)))

  const doCopy = async (): Promise<void> => {
    if (await copyText(code)) {
      setCopied(true)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1600)
    }
  }

  return (
    <div className="ch-code">
      <div className="ch-code-head">
        <span className="ch-code-lang">{lang || 'text'}</span>
        <span className="nb-spacer" />
        {canPreview && (
          <button type="button" className="ch-code-btn" onClick={() => { setTab('preview'); setPreview(true) }}>
            <Eye size={14} /> {t('chat.code.preview')}
          </button>
        )}
        <button type="button" className="ch-code-btn" onClick={doCopy} aria-label={t('chat.code.copyCodeAria')}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? t('chat.code.copied') : t('chat.code.copy')}
        </button>
      </div>
      <pre>{children}</pre>
      {preview && (
        <Modal open onClose={() => setPreview(false)} title={t('chat.code.preview')} width={920} height={640} headerActions={
          <Tabs size="sm" value={tab} onChange={setTab} tabs={[{ id: 'preview', label: t('chat.code.preview') }, { id: 'code', label: t('chat.code.code') }]} aria-label={t('chat.code.previewModeAria')} />
        }>
          {tab === 'preview' ? (
            <iframe className="ch-preview-frame" title={t('chat.code.artifactPreview')} sandbox="allow-scripts" srcDoc={previewDoc(l, code)} />
          ) : (
            <pre className="ch-preview-code">{code}</pre>
          )}
        </Modal>
      )}
    </div>
  )
}
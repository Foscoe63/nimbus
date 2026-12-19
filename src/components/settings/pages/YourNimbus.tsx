import { useMemo, useState } from 'react'
import { Brain, Check, Download, Pencil, Plus, Trash2, Upload, X } from 'lucide-react'
import { Badge, Button, EmptyState, IconButton, Modal, Section, TextArea, TextField, Toggle, toast } from '../../common'
import { api, uid } from '../../../lib/api'
import type { MemoryItem } from '../../../lib/types'
import { DArea, Gate, SRow, errMsg, type PageCtx } from '../kit'
import { useT } from '../../../lib/i18n/useT'

/** Turn pasted text/markdown into one memory entry per bullet or line. */
export function parseMemoryText(text: string): string[] {
  const out: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    let l = raw.trim()
    if (!l) continue
    if (/^#{1,6}\s/.test(l) || /^(-{3,}|\*{3,}|_{3,})$/.test(l) || /^```/.test(l)) continue // headings, rules, fences
    l = l.replace(/^([-*•+]|\d+[.)])\s+/, '').replace(/^\[[ xX]\]\s+/, '').trim()
    if (l.length < 2) continue
    out.push(l.length > 600 ? l.slice(0, 600) : l)
  }
  return out
}

function ImportModal({ open, onClose, ctx }: { open: boolean; onClose(): void; ctx: PageCtx }) {
  const t = useT()
  const [text, setText] = useState('')
  const existing = ctx.config.yourNimbus.memory.items
  const parsed = useMemo(() => {
    const have = new Set(existing.map((i) => i.text.trim().toLowerCase()))
    const seen = new Set<string>()
    return parseMemoryText(text).filter((t) => {
      const k = t.toLowerCase()
      if (have.has(k) || seen.has(k)) return false
      seen.add(k)
      return true
    })
  }, [text, existing])
  const doImport = () => {
    const now = Date.now()
    const items: MemoryItem[] = parsed.map((t, i) => ({ id: uid() + i, text: t, createdAt: now }))
    ctx.patch('yourNimbus.memory.items', [...existing, ...items])
    toast({ title: t(items.length === 1 ? 'settings.yourNimbus.memoryImportedOne' : 'settings.yourNimbus.memoryImportedMany', { count: items.length }), kind: 'success' })
    setText('')
    onClose()
  }
  return (
    <Modal open={open} onClose={onClose} title={t('settings.yourNimbus.importMemory')} width={600} bodyScroll>
      <div className="st-mgr">
        <p className="st-mgr-intro">{t('settings.yourNimbus.pasteNotesFromAnotherApp')}</p>
        <TextArea data-autofocus rows={9} value={text} onValueChange={setText} placeholder={t('settings.yourNimbus.importPlaceholder')} />
        <div className="st-mgr-foot">
          <span className="st-faint">{parsed.length ? t(parsed.length === 1 ? 'settings.yourNimbus.newMemoryFound' : 'settings.yourNimbus.newMemoriesFound', { count: parsed.length }) : t('settings.yourNimbus.nothingToImportYet')}</span>
          <span className="st-spacer" />
          <Button onClick={onClose}>{t('settings.yourNimbus.cancel')}</Button>
          <Button variant="primary" disabled={!parsed.length} onClick={doImport}>{t('settings.yourNimbus.import')}{parsed.length ? ' ' + parsed.length : ''}</Button>
        </div>
      </div>
    </Modal>
  )
}

function MemoryList({ ctx }: { ctx: PageCtx }) {
  const t = useT()
  const items = ctx.config.yourNimbus.memory.items
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [editText, setEditText] = useState('')

  const addItem = () => {
    const t = draft.trim()
    if (!t) return
    ctx.patch('yourNimbus.memory.items', [{ id: uid(), text: t, createdAt: Date.now() }, ...items])
    setDraft('')
  }
  const saveEdit = () => {
    const t = editText.trim()
    if (editing == null) return
    if (!t) { remove(editing); return }
    ctx.patch('yourNimbus.memory.items', items.map((i) => (i.id === editing ? { ...i, text: t } : i)))
    setEditing(null)
  }
  const remove = (id: string) => {
    ctx.patch('yourNimbus.memory.items', items.filter((i) => i.id !== id))
    if (editing === id) setEditing(null)
  }

  return (
    <div className="st-memory">
      <div className="st-mgr-add">
        <TextField
          value={draft}
          placeholder={t('settings.yourNimbus.addSomethingForNimbusTo')}
          aria-label={t('settings.yourNimbus.newMemory')}
          onValueChange={setDraft}
          onKeyDown={(e) => { if (e.key === 'Enter') addItem() }}
        />
        <Button variant="primary" icon={<Plus size={14} />} disabled={!draft.trim()} onClick={addItem}>{t('settings.yourNimbus.add')}</Button>
      </div>
      {items.length === 0 ? (
        <EmptyState compact icon={<Brain size={22} />} title={t('settings.yourNimbus.nothingRememberedYet')} description={t('settings.yourNimbus.addNotesHereOrLet')} />
      ) : (
        <ul className="st-mgr-list">
          {items.map((i) => (
            <li key={i.id} className="st-mgr-item is-top">
              {editing === i.id ? (
                <>
                  <TextArea
                    data-autofocus
                    rows={2}
                    value={editText}
                    onValueChange={setEditText}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveEdit() }
                      if (e.key === 'Escape') { e.stopPropagation(); setEditing(null) }
                    }}
                  />
                  <IconButton label={t('settings.yourNimbus.save')} icon={<Check size={15} />} onClick={saveEdit} />
                  <IconButton label={t('settings.yourNimbus.cancel')} icon={<X size={15} />} onClick={() => setEditing(null)} />
                </>
              ) : (
                <>
                  <div className="st-mgr-text"><div className="st-mem-text">{i.text}</div></div>
                  <IconButton label={t('settings.yourNimbus.edit')} icon={<Pencil size={14} />} onClick={() => { setEditing(i.id); setEditText(i.text) }} />
                  <IconButton label={t('settings.yourNimbus.delete')} icon={<Trash2 size={14} />} danger onClick={() => remove(i.id)} />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function YourNimbusPage({ ctx }: { ctx: PageCtx }) {
  const t = useT()
  const { config } = ctx
  const m = config.yourNimbus.memory
  const [importing, setImporting] = useState(false)
  const exportMemory = async () => {
    try {
      const where = await api.exportData('memory')
      if (where) toast({ title: t('settings.yourNimbus.memoryExported'), body: where, kind: 'success' })
    } catch (e) {
      toast({ title: t('settings.yourNimbus.exportFailed'), body: errMsg(e), kind: 'error' })
    }
  }
  const tg = (key: 'useMemory' | 'searchChats' | 'generateFromChats' | 'includeSensitive') => (v: boolean) => ctx.patch('yourNimbus.memory.' + key, v)
  return (
    <>
      <Gate text="instructions system prompt">
        <Section title={t('settings.yourNimbus.instructions')} description={t('settings.yourNimbus.nimbusKeepsTheseInMind')}>
          <DArea
            rows={6}
            value={config.yourNimbus.instructions}
            placeholder={t('settings.yourNimbus.eGKeepRepliesShort')}
            aria-label={t('settings.yourNimbus.instructions')}
            onCommit={(v) => ctx.patch('yourNimbus.instructions', v)}
          />
        </Section>
      </Gate>

      <Section title={t('settings.yourNimbus.memory')}>
        <SRow title={t('settings.yourNimbus.useMemory')} description={t('settings.yourNimbus.includeYourSavedMemoriesWhen')} control={<Toggle checked={m.useMemory} label={t('settings.yourNimbus.useMemory')} onChange={tg('useMemory')} />} />
        <SRow title={t('settings.yourNimbus.searchAndReferenceChats')} description={t('settings.yourNimbus.letNimbusLookThroughYour')} control={<Toggle checked={m.searchChats} label={t('settings.yourNimbus.searchAndReferenceChats')} onChange={tg('searchChats')} />} />
        <SRow title={t('settings.yourNimbus.generateMemoryFromChats')} description={t('settings.yourNimbus.letNimbusSaveLastingDetails')} control={<Toggle checked={m.generateFromChats} label={t('settings.yourNimbus.generateMemoryFromChats')} onChange={tg('generateFromChats')} />} />
        <SRow title={t('settings.yourNimbus.includeSensitiveTopicsInMemory')} description={t('settings.yourNimbus.allowDetailsAboutThingsLike')} control={<Toggle checked={m.includeSensitive} label={t('settings.yourNimbus.includeSensitiveTopicsInMemory')} onChange={tg('includeSensitive')} />} />
      </Section>

      <Section
        title={t('settings.yourNimbus.nimbussMemory')}
        description={t(m.items.length === 1 ? 'settings.yourNimbus.memoryCountOne' : 'settings.yourNimbus.memoryCountMany', { count: m.items.length })}
        action={
          <span className="st-inline-gap">
            <Button size="sm" icon={<Upload size={13} />} onClick={() => setImporting(true)}>{t('settings.yourNimbus.import')}</Button>
            <Button size="sm" icon={<Download size={13} />} onClick={exportMemory} disabled={!m.items.length}>{t('settings.yourNimbus.export')}</Button>
          </span>
        }
      >
        <Gate text="memory items add edit delete import export notes">
          <MemoryList ctx={ctx} />
        </Gate>
        {!m.useMemory && m.items.length > 0 && <Badge variant="warning">{t('settings.yourNimbus.memoryIsOffSoThese')}</Badge>}
      </Section>
      <ImportModal open={importing} onClose={() => setImporting(false)} ctx={ctx} />
    </>
  )
}

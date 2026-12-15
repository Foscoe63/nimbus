import { useMemo, useState } from 'react'
import { Brain, Check, Download, Pencil, Plus, Trash2, Upload, X } from 'lucide-react'
import { Badge, Button, EmptyState, IconButton, Modal, Section, TextArea, TextField, Toggle, toast } from '../../common'
import { api, uid } from '../../../lib/api'
import type { MemoryItem } from '../../../lib/types'
import { DArea, Gate, SRow, errMsg, type PageCtx } from '../kit'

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
    toast({ title: items.length + (items.length === 1 ? ' memory imported' : ' memories imported'), kind: 'success' })
    setText('')
    onClose()
  }
  return (
    <Modal open={open} onClose={onClose} title="Import memory" width={600} bodyScroll>
      <div className="st-mgr">
        <p className="st-mgr-intro">Paste notes from another app or a Markdown list. Each bullet or line becomes one memory. Duplicates are skipped.</p>
        <TextArea data-autofocus rows={9} value={text} onValueChange={setText} placeholder={'- Prefers TypeScript over JavaScript\n- Works on a Mac mini, uses pnpm\n- Likes short answers'} />
        <div className="st-mgr-foot">
          <span className="st-faint">{parsed.length ? parsed.length + ' new ' + (parsed.length === 1 ? 'memory' : 'memories') + ' found' : 'Nothing to import yet'}</span>
          <span className="st-spacer" />
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!parsed.length} onClick={doImport}>Import {parsed.length || ''}</Button>
        </div>
      </div>
    </Modal>
  )
}

function MemoryList({ ctx }: { ctx: PageCtx }) {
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
          placeholder="Add something for Nimbus to remember…"
          aria-label="New memory"
          onValueChange={setDraft}
          onKeyDown={(e) => { if (e.key === 'Enter') addItem() }}
        />
        <Button variant="primary" icon={<Plus size={14} />} disabled={!draft.trim()} onClick={addItem}>Add</Button>
      </div>
      {items.length === 0 ? (
        <EmptyState compact icon={<Brain size={22} />} title="Nothing remembered yet" description="Add notes here, or let Nimbus add them while you chat." />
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
                  <IconButton label="Save" icon={<Check size={15} />} onClick={saveEdit} />
                  <IconButton label="Cancel" icon={<X size={15} />} onClick={() => setEditing(null)} />
                </>
              ) : (
                <>
                  <div className="st-mgr-text"><div className="st-mem-text">{i.text}</div></div>
                  <IconButton label="Edit" icon={<Pencil size={14} />} onClick={() => { setEditing(i.id); setEditText(i.text) }} />
                  <IconButton label="Delete" icon={<Trash2 size={14} />} danger onClick={() => remove(i.id)} />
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
  const { config } = ctx
  const m = config.yourNimbus.memory
  const [importing, setImporting] = useState(false)
  const exportMemory = async () => {
    try {
      const where = await api.exportData('memory')
      if (where) toast({ title: 'Memory exported', body: where, kind: 'success' })
    } catch (e) {
      toast({ title: 'Export failed', body: errMsg(e), kind: 'error' })
    }
  }
  const tg = (key: 'useMemory' | 'searchChats' | 'generateFromChats' | 'includeSensitive') => (v: boolean) => ctx.patch('yourNimbus.memory.' + key, v)
  return (
    <>
      <Gate text="instructions system prompt">
        <Section title="Instructions" description="Nimbus keeps these in mind in every chat and Code session. They're added to the system prompt.">
          <DArea
            rows={6}
            value={config.yourNimbus.instructions}
            placeholder="e.g. Keep replies short. I use TypeScript and prefer functional style."
            aria-label="Instructions"
            onCommit={(v) => ctx.patch('yourNimbus.instructions', v)}
          />
        </Section>
      </Gate>

      <Section title="Memory">
        <SRow title="Use memory" description="Include your saved memories when Nimbus answers." control={<Toggle checked={m.useMemory} label="Use memory" onChange={tg('useMemory')} />} />
        <SRow title="Search and reference chats" description="Let Nimbus look through your past chats for relevant details." control={<Toggle checked={m.searchChats} label="Search and reference chats" onChange={tg('searchChats')} />} />
        <SRow title="Generate memory from chats" description="Let Nimbus save lasting details from your conversations to memory." control={<Toggle checked={m.generateFromChats} label="Generate memory from chats" onChange={tg('generateFromChats')} />} />
        <SRow title="Include sensitive topics in memory" description="Allow details about things like health or beliefs to be saved." control={<Toggle checked={m.includeSensitive} label="Include sensitive topics in memory" onChange={tg('includeSensitive')} />} />
      </Section>

      <Section
        title="Nimbus's memory"
        description={m.items.length + (m.items.length === 1 ? ' item' : ' items') + ' · stored only on this Mac'}
        action={
          <span className="st-inline-gap">
            <Button size="sm" icon={<Upload size={13} />} onClick={() => setImporting(true)}>Import</Button>
            <Button size="sm" icon={<Download size={13} />} onClick={exportMemory} disabled={!m.items.length}>Export</Button>
          </span>
        }
      >
        <Gate text="memory items add edit delete import export notes">
          <MemoryList ctx={ctx} />
        </Gate>
        {!m.useMemory && m.items.length > 0 && <Badge variant="warning">Memory is off, so these aren't being used</Badge>}
      </Section>
      <ImportModal open={importing} onClose={() => setImporting(false)} ctx={ctx} />
    </>
  )
}

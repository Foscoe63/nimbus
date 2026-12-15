import { Download, FolderInput, Pencil, Pin, PinOff, Trash2 } from 'lucide-react'
import type { MenuItem } from '../common'
import type { Conversation, Project } from '../../lib/types'

export interface ConvActions {
  onRename?(c: Conversation): void
  onPin(c: Conversation): void
  onMove?(c: Conversation, projectId: string | null): void
  onDelete(c: Conversation): void
  onExport?(c: Conversation): void
}

/** Shared "…" / right-click menu for a conversation row or header. */
export function convMenuItems(c: Conversation, projects: Project[], a: ConvActions): MenuItem[] {
  const items: MenuItem[] = []
  if (a.onRename) items.push({ id: 'rename', label: 'Rename', icon: <Pencil size={15} />, onSelect: () => a.onRename?.(c) })
  items.push({
    id: 'pin',
    label: c.pinned ? 'Unpin' : 'Pin',
    icon: c.pinned ? <PinOff size={15} /> : <Pin size={15} />,
    onSelect: () => a.onPin(c)
  })
  if (a.onMove && (c.mode || 'chat') === 'chat') {
    const sub: MenuItem[] = [
      { id: 'mv-none', label: 'No project', checked: !c.projectId, onSelect: () => a.onMove?.(c, null) },
      ...projects.map((p) => ({ id: 'mv-' + p.id, label: p.name, checked: c.projectId === p.id, onSelect: () => a.onMove?.(c, p.id) }))
    ]
    items.push({ id: 'move', label: 'Move to project', icon: <FolderInput size={15} />, submenu: sub })
  }
  if (a.onExport) items.push({ id: 'export', label: 'Export as Markdown', icon: <Download size={15} />, onSelect: () => a.onExport?.(c) })
  items.push({ id: 'sep', type: 'separator' })
  items.push({ id: 'delete', label: 'Delete', icon: <Trash2 size={15} />, danger: true, onSelect: () => a.onDelete(c) })
  return items
}
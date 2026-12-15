# Nimbus common primitives

`import { Modal, Menu, Toggle, ... } from '../common'` (barrel: `src/components/common/index.ts`). Styles: `src/styles/common.css` (all classes `nb-*`), tokens: `src/styles/tokens.css`. Both are imported by `globals.css`.
All components are themed only through CSS tokens and are keyboard accessible. Controls are **controlled** (value + onChange).

## Tokens (CSS custom properties on `<html>`)
- Surfaces: `--c-bg` main, `--c-sidebar`, `--c-pane` right pane, `--c-card` modal/popover base, `--c-surface-2` card on top of a card/modal, `--c-menu`, `--c-input` composer/input, `--c-field` select box, `--c-code`, `--c-user-bubble`.
- Interaction: `--c-row-hover`, `--c-row-selected`, `--c-hover-strong`, `--c-btn`, `--c-btn-hover`, `--c-btn-strong`, `--c-seg-bg`, `--c-seg-active`, `--c-toggle-off`, `--c-focus`.
- Lines/text: `--c-border`, `--c-border-strong`, `--c-text`, `--c-text-2`, `--c-muted`, `--c-faint`.
- Colors: `--c-accent`, `--c-accent-hover`, `--c-accent-weak`, `--c-accent-text` (links on surfaces), `--c-accent-contrast`, `--c-danger|warn|success` (+ `-weak`).
- Radii `--r-xs/sm/row(8)/menu(12)/card(14)/composer(18)/pill`; spacing `--sp-0..9` (2,4,8,12,16,20,24,32,40,56); font sizes `--fs-xs..2xl` (11,12,13,14,16,20,28); shadows `--shadow-sm|menu|modal|toast`; layout `--row-h:34px --sidebar-w:318px --side-panel-w:327px --titlebar-h`; z `--z-modal|menu|tooltip|toast`; motion `--ease --dur-fast --dur`.
- Fonts: `--font-ui` (switched by `html[data-interface-font=system|serif|mono]`), `--font-response` (`data-response-font=match|system|serif|mono`; use on message bodies), `--font-serif`, `--font-mono`. `--transcript-max` from `data-transcript-width=narrow(672)|normal(768)|wide(920)`.
- `data-contrast="more"` strengthens borders/text; `data-reduce-motion="true"` (or `"system"` + OS setting) disables animations/transitions (spinner slows instead).
- Legacy names still resolve: `--bg --surface --sidebar-bg --fg --muted --border --accent --accent-weak --user-bubble --code-bg --hover --shadow --scroll --font --mono` (the `--hl-*` ones stay in globals.css).

## Overlays
- `Modal {open, onClose, title?, width?=520, height?, hideHeader?, children, className?, placement?='center'|'top', bodyScroll?, closeOnBackdrop?=true, closeOnEsc?=true, headerActions?, ariaLabel?}` — portal, focus trap (focuses `[data-autofocus]` else first focusable, restores on close), Esc + outside click. Body is a flex column (`min-height:0`) so children manage their own scroll; `bodyScroll` makes the body scroll. Settings: `width={1020} height={775}`, children = rail + content. Search: `placement="top" hideHeader width={672}` and put `data-autofocus` on your input.
- `ConfirmDialog {open, title, description?, confirmLabel?, cancelLabel?, danger?, onConfirm, onCancel}`.
- `Menu {trigger:(p: MenuTriggerProps)=>ReactNode, items: MenuItem[], placement?, searchable?, searchPlaceholder?, emptyText?, width?, minWidth?=200, matchAnchorWidth?, gap?, title?, className?, open?, onOpenChange?, disabled?}` — spread `p` on one element: `trigger={(p)=><Button {...p}>Auto</Button>}`. Closes on select/Esc/outside click; focus returns to trigger.
- `MenuSurface {open, anchorRect, onClose(reason?), items, placement?, ...same options, anchorEl?}` — controlled; get `anchorRect` from `rectOf(el)` or `pointRect(x,y)`.
- `MenuItem {id, label?, icon?, shortcut?, checked?, disabled?, danger?, onSelect?, submenu?, badge?, type?:'item'|'separator'|'header'|'custom', render?, description?, keepOpen?, alwaysShow?}` — `checked:true` draws the blue ✓ on the right; `description` makes a two-line row; `shortcut` accepts an accelerator or glyphs; `alwaysShow` keeps an item visible while searching (e.g. "New project"); `type:'header'` is the small muted title ("Permission mode"). Keys: ↑ ↓ Home End Enter, → opens submenu, ← / Esc closes it, Esc closes menu, typing filters when `searchable`.
- `ContextMenu {items | ()=>items, children, disabled?}` (right-click, uses `display: contents`) and hook `useContextMenu(items) → {onContextMenu, element, close}`.
- `Popover {open, anchorRect, placement?, gap?, matchAnchorWidth?, className?, style?, panelProps?, panelRef?, children}` — bare positioned floating panel (portal, flips/clamps to viewport). You own closing (pair with `useClickOutside` + `useEscape`). `Placement` = bottom|top(-start|-end), right-start|right-end|left-start|left-end. Helpers `rectOf`, `pointRect`, `computePosition`.
- `Tooltip {label, shortcut?, side?='bottom', delay?=400, disabled?, children: single element}`.
- `ToastHost` (mount once) · `toast({title, body?, kind?:'info'|'success'|'warning'|'error', duration?=5000 (0=stay), action?:{label,onClick}}) → id` · `dismissToast(id)` · `clearToasts()` · `setToastPersist(bool)` (true = never auto-dismiss).

## Controls
- `Button {variant?:'default'|'primary'|'ghost'|'danger', size?:'sm'|'md', icon?, iconRight?, loading?, ...button attrs}` — default is the grey pill (Edit / Manage / Open).
- `IconButton {label (aria + tooltip), icon, active?, size?:'sm'(28)|'md'(32), shortcut?, tooltip?=true, tooltipSide?, danger?, ...button attrs}`.
- `Toggle {checked, onChange(next), disabled?, label?, id?}` 44×26.
- `Segmented<T> {options:{value,label?,icon?,title?,disabled?}[], value, onChange, size?:'sm'|'md', disabled?, aria-label?}` — icon-only when `label` omitted (give `title`).
- `Tabs<T> {tabs:{id,label,icon?,count?,disabled?}[], value, onChange, size?, aria-label?}` pill tabs; active = `--c-row-selected`.
- `Select<T> {value, options:{value,label,description?,icon?,disabled?}[], onChange(v), placeholder?, width?, variant?:'field'|'plain', size?, disabled?, align?, searchable?, aria-label?}` — 'field' = grey box (Code settings), 'plain' = text + chevron (Appearance settings).
- `Checkbox {checked, onChange(next), label?, disabled?, indeterminate?}`.
- `SearchInput {value, onChange(string), placeholder?='Search', hint?, trailing?, size?:'sm'|'md', variant?:'filled'|'outlined', inputRef?, onKeyDown?, ...input attrs}` — Esc clears when non-empty; `hint` (e.g. `<Kbd/>`) shows while empty.
- `TextField {label?, hint?, error?, leading?, trailing?, invalid?, mono?, onValueChange?(string), ...input attrs}` and `TextArea {label?, hint?, error?, invalid?, mono?, onValueChange?, rows?=4, ...textarea attrs}` — native `onChange` also works; both forward refs.
- `Badge {variant?:'neutral'|'accent'|'warning'|'danger'|'success', size?:'sm'|'md', title?, children}`; shortcuts `LocalOnlyBadge`, `BetaBadge`, `RecommendedBadge`.
- `Kbd {accelerator?, children?, tone?:'default'|'inverse'}` — `<Kbd accelerator="CommandOrControl+Shift+K"/>` renders ⇧ ⌘ K as separate key caps.

## Layout
- `Section {title?, description?, action?, children}` heading + Rows (36px gap below). `Row {title, description?, badge?, control?, children?, indent?:0|1|2, disabled?, icon?, onClick?, align?:'center'|'start'}` — text left, control right, 1px divider between consecutive rows, 52px min height (≈68px with description); `children` renders full-width under the text.
- `Card {as?, title?, action?, padding?=16, interactive?, selected?, ...div attrs}` · `Divider {vertical?}` · `ProgressBar {value 0..1, marker?, height?=6, color?:'accent'|'warn'|'danger'|'success'|'neutral'|css, label?}` · `Spinner {size?=16}` · `EmptyState {icon?, title, description?, action?, compact?}` · `Avatar {name?, size?=28, src?, tone?:'neutral'|'accent'}`.

## Hooks (hooks.ts)
- `useClickOutside(refOrRefs, handler, enabled?=true)` (mousedown/touchstart, capture).
- `useHotkey(accelerator, handler, {enabled?, allowInInput?, preventDefault?})` Electron syntax; ignores typing in inputs unless the combo has a modifier.
- `useEscape(active, onEscape)` — stacked Esc layers (menu above modal above page); `useFocusTrap(ref, active)`; `useControllable(value, default, onChange)`; `useDebouncedValue(v, ms?)`.

## Formatting (format.ts)
- `formatAccelerator('CommandOrControl+Shift+K') → '⇧⌘K'` (macOS; 'Ctrl+Shift+K' elsewhere), `formatAcceleratorParts(accel) → ['⇧','⌘','K']`, `parseAcceleratorFromEvent(e) → 'CommandOrControl+Shift+K' | null` (null while only modifiers are down; mac ⌘→CommandOrControl, ⌃→Control), `matchesAccelerator(e, accel)`, `keyFromEvent`, `isMac`.
- `formatBytes(n)`, `formatCompactNumber(n)` (1.2K), `formatPercent(0.42) → '42%'`, `formatRelativeTime(ts)`, `greetingFor(date?) → 'Good morning'|…`.

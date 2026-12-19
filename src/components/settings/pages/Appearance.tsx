import { Monitor, Moon, Sun } from 'lucide-react'
import { Kbd, Section, Segmented, Select } from '../../common'
import type { AppConfig } from '../../../lib/types'
import { DText, Gate, SRow, type PageCtx } from '../kit'
import { Toggle } from '../../common'
import { makeT, resolveLocale } from '../../../lib/i18n'

/* Theme ids stored in appearance.codeThemeLight / codeThemeDark.
   The shell's CSS maps these ids to --hl-* colours; this page only stores the id and draws a preview. */
export const LIGHT_THEMES = [
  { value: 'nimbus-light', label: 'Nimbus Light' },
  { value: 'github-light', label: 'GitHub Light' },
  { value: 'solarized-light', label: 'Solarized Light' },
  { value: 'one-light', label: 'One Light' },
  { value: 'catppuccin-latte', label: 'Catppuccin Latte' },
  { value: 'rose-pine-dawn', label: 'Rosé Pine Dawn' },
  { value: 'gruvbox-light', label: 'Gruvbox Light' },
  { value: 'ayu-light', label: 'Ayu Light' }
]
export const DARK_THEMES = [
  { value: 'nimbus-dark', label: 'Nimbus Dark' },
  { value: 'tokyo-night', label: 'Tokyo Night' },
  { value: 'dracula', label: 'Dracula' },
  { value: 'monokai', label: 'Monokai' },
  { value: 'github-dark', label: 'GitHub Dark' },
  { value: 'one-dark', label: 'One Dark' },
  { value: 'catppuccin-mocha', label: 'Catppuccin Mocha' },
  { value: 'nord', label: 'Nord' },
  { value: 'gruvbox-dark', label: 'Gruvbox Dark' },
  { value: 'rose-pine', label: 'Rosé Pine' },
  { value: 'night-owl', label: 'Night Owl' },
  { value: 'synthwave-84', label: "Synthwave '84" },
  { value: 'cobalt', label: 'Cobalt' },
  { value: 'shades-of-coffee', label: 'Shades of Coffee' },
  { value: 'morning-brew-dark-roast', label: 'Morning Brew — Dark Roast' },
  { value: 'pumpkin-hearth-dark', label: 'Pumpkin Hearth Theme Dark' }
]

interface Pal { dark: boolean; bg: string; fg: string; kw: string; fn: string; str: string; param: string; gutter: string }
const PALETTES: Record<string, Pal> = {
  'nimbus-light': { dark: false, bg: '#fbfaf8', fg: '#2d2a26', kw: '#c2562f', fn: '#7a4fc4', str: '#2f7d4f', param: '#1f6fb2', gutter: '#a8a29a' },
  'github-light': { dark: false, bg: '#ffffff', fg: '#24292f', kw: '#cf222e', fn: '#8250df', str: '#0a3069', param: '#953800', gutter: '#8c959f' },
  'nimbus-dark': { dark: true, bg: '#1b1a19', fg: '#e8e4df', kw: '#e88c63', fn: '#b79cf2', str: '#9fd08c', param: '#7fb4f0', gutter: '#6f6a64' },
  'tokyo-night': { dark: true, bg: '#1a1b26', fg: '#c0caf5', kw: '#bb9af7', fn: '#7aa2f7', str: '#9ece6a', param: '#e0af68', gutter: '#565f89' },
  dracula: { dark: true, bg: '#282a36', fg: '#f8f8f2', kw: '#ff79c6', fn: '#50fa7b', str: '#f1fa8c', param: '#ffb86c', gutter: '#6272a4' },
  monokai: { dark: true, bg: '#272822', fg: '#f8f8f2', kw: '#f92672', fn: '#a6e22e', str: '#e6db74', param: '#fd971f', gutter: '#75715e' },
  'github-dark': { dark: true, bg: '#0d1117', fg: '#e6edf3', kw: '#ff7b72', fn: '#d2a8ff', str: '#a5d6ff', param: '#ffa657', gutter: '#6e7681' },
  'solarized-light': { dark: false, bg: '#fdf6e3', fg: '#657b83', kw: '#859900', fn: '#268bd2', str: '#2aa198', param: '#b58900', gutter: '#93a1a1' },
  'one-light': { dark: false, bg: '#fafafa', fg: '#383a42', kw: '#a626a4', fn: '#4078f2', str: '#50a14f', param: '#c18401', gutter: '#a0a1a7' },
  'catppuccin-latte': { dark: false, bg: '#eff1f5', fg: '#4c4f69', kw: '#8839ef', fn: '#1e66f5', str: '#40a02b', param: '#df8e1d', gutter: '#8c8fa1' },
  'rose-pine-dawn': { dark: false, bg: '#faf4ed', fg: '#575279', kw: '#b4637a', fn: '#907aa9', str: '#286983', param: '#d7827e', gutter: '#9893a5' },
  'gruvbox-light': { dark: false, bg: '#fbf1c7', fg: '#3c3836', kw: '#9d0006', fn: '#b57614', str: '#79740e', param: '#076678', gutter: '#928374' },
  'ayu-light': { dark: false, bg: '#f8f9fa', fg: '#5c6166', kw: '#fa8d3e', fn: '#399ee6', str: '#86b300', param: '#f07178', gutter: '#abb0b6' },
  'one-dark': { dark: true, bg: '#282c34', fg: '#abb2bf', kw: '#c678dd', fn: '#61afef', str: '#98c379', param: '#e5c07b', gutter: '#5c6370' },
  'catppuccin-mocha': { dark: true, bg: '#1e1e2e', fg: '#cdd6f4', kw: '#cba6f7', fn: '#89b4fa', str: '#a6e3a1', param: '#f9e2af', gutter: '#6c7086' },
  nord: { dark: true, bg: '#2e3440', fg: '#d8dee9', kw: '#81a1c1', fn: '#88c0d0', str: '#a3be8c', param: '#d08770', gutter: '#616e88' },
  'gruvbox-dark': { dark: true, bg: '#282828', fg: '#ebdbb2', kw: '#fb4934', fn: '#fabd2f', str: '#b8bb26', param: '#fe8019', gutter: '#928374' },
  'rose-pine': { dark: true, bg: '#191724', fg: '#e0def4', kw: '#eb6f92', fn: '#c4a7e7', str: '#9ccfd8', param: '#ebbcba', gutter: '#6e6a86' },
  'night-owl': { dark: true, bg: '#011627', fg: '#d6deeb', kw: '#c792ea', fn: '#82aaff', str: '#ecc48d', param: '#addb67', gutter: '#637777' },
  'synthwave-84': { dark: true, bg: '#262335', fg: '#e8e8f0', kw: '#ff7edb', fn: '#72f1b8', str: '#91e2ff', param: '#fede5d', gutter: '#8a7fb8' },
  'shades-of-coffee': { dark: true, bg: '#312727', fg: '#e4e4e7', kw: '#f37b5e', fn: '#5cfa8c', str: '#ffd641', param: '#35c4b5', gutter: '#897e7d' },
  'morning-brew-dark-roast': { dark: true, bg: '#1d140d', fg: '#efdeca', kw: '#e8ae6b', fn: '#f2c894', str: '#d98e4a', param: '#c17f45', gutter: '#917968' },
  'pumpkin-hearth-dark': { dark: true, bg: '#38231b', fg: '#fdeecf', kw: '#e5753d', fn: '#f6c896', str: '#facc99', param: '#b9ca97', gutter: '#b3957d' },
  cobalt: { dark: true, bg: '#193549', fg: '#ffffff', kw: '#ff628c', fn: '#ffdd00', str: '#b4ffd9', param: '#7fdbff', gutter: '#0087c5' }
}

export function ThemePreview({ id }: { id: string }) {
  const p = PALETTES[id] ?? PALETTES['nimbus-dark']
  const del = p.dark ? 'rgba(255,90,90,0.22)' : 'rgba(255,90,90,0.18)'
  const add = p.dark ? 'rgba(70,200,110,0.20)' : 'rgba(60,180,100,0.20)'
  const k = (t: string) => <span style={{ color: p.kw }}>{t}</span>
  const Line = ({ n, bg, mark, children }: { n: number; bg?: string; mark?: string; children: React.ReactNode }) => (
    <div className="st-pv-line" style={{ background: bg }}>
      <span className="st-pv-mark" style={{ background: mark }} />
      <span className="st-pv-n" style={{ color: p.gutter }}>{n}</span>
      <span>{children}</span>
    </div>
  )
  return (
    <div className="st-pv" style={{ background: p.bg, color: p.fg }} aria-label={id + ' preview'}>
      <Line n={1}>{k('function')} <span style={{ color: p.fn }}>greet</span>({<span style={{ color: p.param }}>name</span>}: {k('string')}) {'{'}</Line>
      <Line n={2} bg={del} mark="#e5534b">{'  '}{k('return')} <span style={{ color: p.str }}>"Hello, "</span> + <span style={{ color: p.param }}>name</span>;</Line>
      <Line n={2} bg={add} mark="#3fb950">{'  '}{k('return')} <span style={{ color: p.str }}>{'`Hello, ${'}</span><span style={{ color: p.param }}>name</span><span style={{ color: p.str }}>{'}!`'}</span>;</Line>
      <Line n={3}>{'}'}</Line>
    </div>
  )
}

const FONT_SIZES = [11, 12, 13, 14, 15, 16, 18]
const TEXT_SIZES = [13, 14, 15, 16, 17, 18, 20]
const ZOOMS = [75, 80, 90, 100, 110, 125, 150]

export function AppearancePage({ ctx }: { ctx: PageCtx }) {
  const { config } = ctx
  const a = config.appearance
  const set = (k: keyof AppConfig['appearance']) => (v: unknown) => ctx.patch('appearance.' + k, v)
  const t = makeT(resolveLocale(config.desktop.locale ?? ''))
  return (
    <>
      <Section title={t('appearance.section.general')}>
        <SRow
          title="Theme"
          kw="dark light system color scheme"
          control={
            <Segmented<AppConfig['theme']>
              aria-label="Theme"
              value={config.theme}
              onChange={(v) => ctx.patch('theme', v)}
              options={[
                { value: 'system', icon: <Monitor size={16} />, title: 'Match system' },
                { value: 'light', icon: <Sun size={16} />, title: 'Light' },
                { value: 'dark', icon: <Moon size={16} />, title: 'Dark' }
              ]}
            />
          }
        />
        <SRow
          title={t('appearance.language')}
          kw="language locale english german spanish french italian portuguese japanese korean russian chinese i18n"
          description={t('appearance.language.description')}
          control={
            <Select variant="plain" value={config.desktop.locale || ''} aria-label={t('appearance.language')} onChange={(v) => ctx.patch('desktop.locale', v)}
              options={[{ value: '', label: t('appearance.language.system') }, { value: 'en', label: 'English' }, { value: 'de', label: 'Deutsch' }, { value: 'es', label: 'Español' }, { value: 'fr', label: 'Français' }, { value: 'it', label: 'Italiano' }, { value: 'pt', label: 'Português (Brasil)' }, { value: 'ja', label: '日本語' }, { value: 'ko', label: '한국어' }, { value: 'ru', label: 'Русский' }, { value: 'zh', label: '中文' }]} />
          }
        />
        <SRow
          title="Interface font"
          control={
            <Select variant="plain" value={a.interfaceFont} aria-label="Interface font" onChange={set('interfaceFont')}
              options={[{ value: 'system', label: 'Default · System' }, { value: 'serif', label: 'Serif' }, { value: 'mono', label: 'Monospace' }]} />
          }
        />
        <SRow
          title="Response font"
          control={
            <Select variant="plain" value={a.responseFont} aria-label="Response font" onChange={set('responseFont')}
              options={[{ value: 'match', label: 'Match interface' }, { value: 'system', label: 'System' }, { value: 'serif', label: 'Serif' }, { value: 'mono', label: 'Monospace' }]} />
          }
        />
        <SRow
          title="Text size"
          description="Base size of chat text."
          control={
            <Select variant="plain" value={config.fontSize} aria-label="Text size" onChange={(v) => ctx.patch('fontSize', v)}
              options={(TEXT_SIZES.includes(config.fontSize) ? TEXT_SIZES : [...TEXT_SIZES, config.fontSize].sort((x, y) => x - y)).map((n) => ({ value: n, label: n === 15 ? 'Default · 15 px' : n + ' px' }))} />
          }
        />
        <SRow
          title="Transcript width"
          control={
            <Select variant="plain" value={a.transcriptWidth} aria-label="Transcript width" onChange={set('transcriptWidth')}
              options={[{ value: 'narrow', label: 'Narrow' }, { value: 'normal', label: 'Normal' }, { value: 'wide', label: 'Wide' }]} />
          }
        />
        <SRow
          title="Zoom"
          control={
            <Select<number> variant="plain" value={a.zoom} aria-label="Zoom" onChange={set('zoom')}
              options={(ZOOMS.includes(a.zoom) ? ZOOMS : [...ZOOMS, a.zoom].sort((x, y) => x - y)).map((n) => ({ value: n, label: n + '%' }))} />
          }
        />
      </Section>

      <Section title={t('appearance.section.accessibility')}>
        <SRow
          title="Motion"
          description="Reduce motion in the app, or follow your system setting."
          control={
            <Select variant="plain" value={a.motion} aria-label="Motion" onChange={set('motion')}
              options={[{ value: 'system', label: 'System' }, { value: 'reduce', label: 'Reduce' }, { value: 'full', label: 'Full' }]} />
          }
        />
        <SRow
          title="Contrast"
          description="Increase color contrast for text and UI, or follow your system setting."
          control={
            <Select variant="plain" value={a.contrast} aria-label="Contrast" onChange={set('contrast')}
              options={[{ value: 'system', label: 'System' }, { value: 'more', label: 'More' }, { value: 'normal', label: 'Normal' }]} />
          }
        />
        <SRow
          title="Popups"
          description="Keep popups on screen until you close them. Otherwise they're dismissed automatically after a few seconds."
          control={
            <Select variant="plain" value={a.popups} aria-label="Popups" onChange={set('popups')}
              options={[{ value: 'auto-dismiss', label: 'Auto-dismiss' }, { value: 'persist', label: 'Stay until closed' }]} />
          }
        />
        <SRow
          title="Dynamic conversations (virtualization)"
          kw="long conversations performance screen readers"
          description={
            <>
              Load and unload messages in long conversations to keep scrolling smooth. Screen readers can't reach messages that are unloaded. Turn this off to keep everything loaded.
              <br />
              Tip: to see the full outline of any conversation, press <Kbd accelerator="CommandOrControl+K" /> and type “Conversation outline”.
            </>
          }
          control={<Toggle checked={a.dynamicConversations} label="Dynamic conversations" onChange={set('dynamicConversations')} />}
        />
        <SRow
          title="Scroll to the bottom on send"
          description="Scroll down to your new message when you send it. Turn this off to stay where you are reading."
          control={<Toggle checked={a.scrollToBottomOnSend} label="Scroll to the bottom on send" onChange={set('scrollToBottomOnSend')} />}
        />
        <SRow
          title="Single-key shortcuts"
          description="Start typing anywhere to write a message, and press / to search a list. Turn this off if dictation or stray keys move you away from what you're doing."
          control={<Toggle checked={a.singleKeyShortcuts} label="Single-key shortcuts" onChange={set('singleKeyShortcuts')} />}
        />
      </Section>

      <Section title={t('appearance.section.code')}>
        <Gate text="code theme light dark preview diff">
          <div className="st-themes">
            <div className="st-theme">
              <div className="st-theme-label">Light theme</div>
              <Select width="100%" value={a.codeThemeLight} aria-label="Light code theme" options={LIGHT_THEMES} onChange={set('codeThemeLight')} />
              <ThemePreview id={a.codeThemeLight} />
            </div>
            <div className="st-theme">
              <div className="st-theme-label">Dark theme</div>
              <Select width="100%" value={a.codeThemeDark} aria-label="Dark code theme" options={DARK_THEMES} onChange={set('codeThemeDark')} />
              <ThemePreview id={a.codeThemeDark} />
            </div>
          </div>
        </Gate>
        <SRow
          title="Code font"
          description="Use your own monospace font for code and the terminal."
          control={<DText className="st-w-260" value={a.codeFont} placeholder="e.g. JetBrains Mono" aria-label="Code font" onCommit={(v) => ctx.patch('appearance.codeFont', v.trim())} />}
        />
        <SRow
          title="Code font size"
          description="Applies to open files, diffs, code blocks, command output, and the terminal."
          control={
            <Select<number> value={a.codeFontSize} width={200} aria-label="Code font size" onChange={set('codeFontSize')}
              options={(FONT_SIZES.includes(a.codeFontSize) ? FONT_SIZES : [...FONT_SIZES, a.codeFontSize].sort((x, y) => x - y)).map((n) => ({ value: n, label: n === 13 ? 'Default · 13 px' : n + ' px' }))} />
          }
        />
      </Section>
    </>
  )
}

import { Children, isValidElement, memo, type ReactElement, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import rehypeHighlight from 'rehype-highlight'
import { CodeBlock } from '../components/chat/CodeBlock'
import { api } from './api'

function textOf(n: ReactNode): string {
  if (n == null || typeof n === 'boolean') return ''
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (Array.isArray(n)) return n.map(textOf).join('')
  if (isValidElement(n)) return textOf((n.props as { children?: ReactNode }).children)
  return ''
}

const BLOCKED = () => null

const components = {
  a: (props: any) => (
    <a
      href={props.href}
      className="link"
      onClick={(e) => {
        e.preventDefault()
        if (!props.href || !/^(https?:|mailto:)/i.test(props.href)) return
        if (/^https?:/i.test(props.href)) {
          void api.getConfig().then((cfg) => {
            if (cfg.desktop.openLinksInBuiltInBrowser) window.dispatchEvent(new CustomEvent('nimbus:open-browser-url', { detail: { url: props.href } }))
            else void api.openExternal(props.href)
          }).catch(() => { void api.openExternal(props.href) })
        } else void api.openExternal(props.href)
      }}
    >
      {props.children}
    </a>
  ),
  pre: (props: any) => {
    const el = Children.toArray(props.children)[0] as ReactElement<{ className?: string; children?: ReactNode }> | undefined
    const cls = (el && isValidElement(el) && el.props.className) || ''
    const lang = /language-([\w+#.-]+)/.exec(cls)?.[1]
    const code = textOf(el && isValidElement(el) ? el.props.children : props.children).replace(/\n$/, '')
    return <CodeBlock lang={lang} code={code}>{props.children}</CodeBlock>
  },
  table: (props: any) => <div className="md-table"><table>{props.children}</table></div>,
  script: BLOCKED,
  style: BLOCKED,
  iframe: BLOCKED,
  object: BLOCKED,
  embed: BLOCKED,
  form: BLOCKED,
  link: BLOCKED,
  meta: BLOCKED
}

const rehype = [rehypeRaw, [rehypeHighlight, { detect: false, ignoreMissing: true }]] as any

function MarkdownImpl({ content }: { content: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={rehype} components={components as any}>
      {content}
    </ReactMarkdown>
  )
}

export const Markdown = memo(MarkdownImpl)
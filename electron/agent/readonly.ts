// Read-only shell command allowlist used by the Explore/Plan agents and by plan mode.
import path from 'path'
import { parseShell } from './permissions'

const SAFE = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'file', 'stat', 'pwd', 'which', 'whereis', 'type', 'tree', 'du', 'df',
  'sort', 'uniq', 'cut', 'tr', 'basename', 'dirname', 'realpath', 'readlink', 'jq', 'date', 'uname', 'echo', 'printf', 'true', 'false',
  'diff', 'cmp', 'column', 'nl', 'rev', 'tac', 'md5', 'shasum', 'sha256sum', 'md5sum', 'xxd', 'od', 'strings', 'less', 'more', 'id', 'whoami',
  'hostname', 'test', '[', 'seq', 'expr', 'fd', 'ag', 'lsof', 'ps', 'git', 'sed', 'awk', 'find', 'node', 'python3', 'python'
])
// tools that are only safe in a narrow form
const GIT_OK = new Set([
  'status', 'log', 'diff', 'show', 'blame', 'ls-files', 'ls-tree', 'rev-parse', 'rev-list', 'describe', 'shortlog', 'cat-file', 'merge-base',
  'name-rev', 'for-each-ref', 'grep', 'reflog', 'whatchanged', 'count-objects', 'check-ignore', 'diff-tree', 'diff-index', 'show-ref', 'help', 'version'
])

export function readOnlyBashViolation(command: string): string | null {
  if (/\$\(|`|<\(|>\(/.test(command)) return 'command substitution is not allowed in read-only mode'
  if (/(^|[^<])<<(?!<)/.test(command)) return 'heredocs are not allowed in read-only mode'
  const cmds = parseShell(command)
  if (!cmds.length) return null
  for (const sc of cmds) {
    for (const r of sc.redirects) {
      const t = r.trim()
      if (t === '/dev/null' || t.startsWith('&')) continue
      return 'output redirection is not allowed in read-only mode'
    }
    let words = sc.words
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words = words.slice(1)
    if (!words.length) continue
    const cmd = path.basename(words[0])
    const args = words.slice(1)
    if (!SAFE.has(cmd)) return '"' + cmd + '" is not on the read-only command list'
    if (cmd === 'git') {
      const i = args.findIndex((a) => !a.startsWith('-'))
      const sub = i >= 0 ? args[i] : ''
      if (sub === 'branch' || sub === 'tag' || sub === 'remote' || sub === 'stash' || sub === 'config') {
        const rest = args.slice(i + 1)
        const listing =
          (sub === 'branch' && rest.every((a) => /^(-a|-r|-v|-vv|--list|--show-current|--contains|--merged|--no-merged|--all|--remotes|--verbose)$/.test(a) || !a.startsWith('-')) && !rest.some((a) => /^-[dDmMcC]$/.test(a))) ||
          (sub === 'tag' && (rest.length === 0 || rest.every((a) => /^(-l|--list|-n\d*|--contains|--sort=.*)$/.test(a)))) ||
          (sub === 'remote' && (rest.length === 0 || rest[0] === '-v' || rest[0] === 'show' || rest[0] === 'get-url')) ||
          (sub === 'stash' && (rest[0] === 'list' || rest[0] === 'show')) ||
          (sub === 'config' && rest.some((a) => a === '--get' || a === '--list' || a === '-l' || a === '--get-all'))
        if (!listing) return 'git ' + sub + ' with those arguments may modify the repository'
      } else if (!GIT_OK.has(sub)) return 'git ' + (sub || '') + ' is not allowed in read-only mode'
      if (args.some((a) => a === '--output' || a.startsWith('--output=') || a === '--ext-diff' || a === '-c')) return 'unsafe git option'
    }
    if (cmd === 'sed' && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a === '--in-place' || a.startsWith('--in-place'))) return 'sed -i modifies files'
    if (cmd === 'sed' && args.some((a) => /(^|;|\{|\s)[wWeE]\s*[^;\s]*$/.test(a) && !a.startsWith('-'))) return 'sed write/execute commands are not allowed'
    if (cmd === 'awk' && args.some((a) => /system\s*\(|getline|print[^;]*>|\|\s*"/.test(a))) return 'awk with side effects is not allowed'
    if (cmd === 'find' && args.some((a) => /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(a))) return 'find with side effects is not allowed'
    if (cmd === 'sort' && args.some((a) => a === '-o' || a.startsWith('--output'))) return 'sort -o writes files'
    if ((cmd === 'node' || cmd === 'python3' || cmd === 'python') && !args.every((a) => a === '-v' || a === '--version' || a === '-V')) return cmd + ' can run arbitrary code'
    if (cmd === 'less' || cmd === 'more') return 'pagers are interactive'
    if (cmd === 'ps' || cmd === 'lsof') continue
  }
  return null
}

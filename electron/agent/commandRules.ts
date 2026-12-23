// What auto mode may run without asking. Anything not listed here is "unknown" and goes to approval.
// Pure Node, no electron imports.

/** Paths that hold credentials. Reading them always needs the user, whatever the mode or project folder. */
const CREDENTIALS = /(^|[/\s"'=:@<])(\.ssh|\.aws|\.gnupg|\.kube|\.netrc|\.pypirc|\.npmrc|\.git-credentials|\.docker\/config\.json|\.config\/(gh|gcloud)|Library\/Keychains|google-tokens\.json)(?=$|[/\s"';|&)<>*])/i
export function mentionsCredentials(text: string): boolean {
  return CREDENTIALS.test(text)
}

/** Commands that only read. Paths outside the project still need approval, except system folders. */
export const READERS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'file', 'stat', 'pwd', 'which', 'whereis', 'type', 'tree', 'du', 'df',
  'sort', 'uniq', 'cut', 'tr', 'basename', 'dirname', 'realpath', 'readlink', 'jq', 'date', 'uname', 'echo', 'printf', 'true', 'false', ':',
  'diff', 'cmp', 'comm', 'column', 'nl', 'rev', 'tac', 'md5', 'shasum', 'sha256sum', 'md5sum', 'xxd', 'od', 'strings', 'less', 'more', 'id', 'whoami',
  'hostname', 'test', '[', '[[', 'seq', 'expr', 'fd', 'ag', 'lsof', 'ps', 'sed', 'awk', 'find', 'sleep', 'wait', 'cd', 'pushd', 'popd', 'exit',
  'return', 'break', 'continue', 'set', 'export', 'local', 'sw_vers', 'plutil', 'paste', 'fold', 'fmt'
])

/** Development tools with no dangerous subcommands of their own (they run the project's code). */
const TOOLS = new Set([
  'tsc', 'eslint', 'prettier', 'biome', 'vitest', 'jest', 'mocha', 'vite', 'electron-vite', 'webpack', 'rollup', 'esbuild', 'make', 'cmake', 'ninja',
  'pytest', 'ruff', 'mypy', 'black', 'flake8', 'rspec', 'rustc', 'rustfmt', 'gofmt', 'swiftc', 'swiftlint', 'swiftformat', 'xcodebuild', 'clang', 'clang++',
  'gcc', 'g++', 'cc', 'c++', 'javac', 'gradle', 'gradlew', 'mvn', 'mvnw'
])

const JS_PACKAGES = ['', 'install', 'i', 'ci', 'add', 'remove', 'uninstall', 'run', 'test', 't', 'build', 'start', 'dev', 'lint', 'ls', 'list', 'outdated', 'view', 'why', 'audit', 'typecheck']
/** Tools where only these subcommands are routine. '' means flags only, such as --version. */
const SUBCOMMANDS: Record<string, Set<string>> = {
  npm: new Set(JS_PACKAGES), pnpm: new Set(JS_PACKAGES), yarn: new Set(JS_PACKAGES), bun: new Set(JS_PACKAGES),
  cargo: new Set(['', 'build', 'b', 'check', 'c', 'test', 't', 'run', 'r', 'fmt', 'clippy', 'doc', 'tree', 'metadata', 'bench', 'add', 'remove', 'update']),
  go: new Set(['build', 'test', 'vet', 'fmt', 'mod', 'list', 'version', 'doc', 'env']),
  swift: new Set(['', 'build', 'test', 'run', 'package', 'format']),
  pip: new Set(['', 'install', 'list', 'show', 'freeze', 'check']), pip3: new Set(['', 'install', 'list', 'show', 'freeze', 'check']),
  uv: new Set(['', 'sync', 'lock', 'tree']),
  git: new Set([
    '', 'status', 'log', 'diff', 'show', 'blame', 'ls-files', 'ls-tree', 'rev-parse', 'rev-list', 'describe', 'shortlog', 'cat-file', 'merge-base',
    'name-rev', 'for-each-ref', 'grep', 'whatchanged', 'count-objects', 'check-ignore', 'diff-tree', 'diff-index', 'show-ref', 'help', 'version',
    'add', 'commit', 'checkout', 'switch', 'fetch', 'pull', 'push', 'stash', 'merge', 'rebase', 'branch', 'tag', 'init', 'mv', 'rm', 'cherry-pick',
    'revert', 'reset', 'clean', 'restore', 'remote', 'config', 'reflog'
  ])
}
const GH_READ = new Set(['view', 'list', 'status', 'diff', 'checks'])
const PY_MODULES = new Set(['pytest', 'unittest', 'pip', 'venv', 'json.tool', 'mypy', 'ruff', 'black', 'compileall', 'build'])
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash'])
const INTERPRETER = /^(node|deno|python[\d.]*|ruby|perl|php|bash|sh|zsh|dash|ksh|fish|osascript|tclsh|lua)$/

export function isInterpreter(cmd: string): boolean {
  return INTERPRETER.test(cmd)
}

/** Environment assignments that change which code later commands load. */
export const LOADER_VAR = /^(PATH|DYLD_\w+|LD_\w+|GIT_\w+|NODE_OPTIONS|BASH_ENV|ENV|ZDOTDIR|IFS|PYTHON\w+|PERL5\w+|RUBY\w+|EDITOR|VISUAL|PAGER|SHELL|HOME)\+?=/

export interface CommandConcern {
  /** always goes to approval and can never be remembered */
  risks: string[]
  /** not known to be routine: approval in auto mode, but "Always allow" may cover it */
  unknown: boolean
}

function gitRisk(sub: string, rest: string[]): string | undefined {
  const has = (...flags: string[]): boolean => rest.some((a) => flags.includes(a.split('=')[0]))
  const short = (letters: string): boolean => rest.some((a) => new RegExp('^-[a-zA-Z]*[' + letters + ']').test(a) && !a.startsWith('--'))
  const names = rest.filter((a) => !a.startsWith('-'))
  if (has('--upload-pack', '--receive-pack', '--exec', '--ext-diff', '--output', '--exec-path')) return 'uses a git option that can run or overwrite files'
  switch (sub) {
    case 'reset': return has('--hard', '--merge', '--keep') ? 'discards uncommitted changes' : undefined
    case 'clean': return has('--dry-run') || short('n') ? undefined : 'deletes untracked files'
    case 'restore': return has('--staged') && !has('--worktree') ? undefined : 'discards uncommitted changes'
    case 'checkout': case 'switch':
      return rest.includes('--') || rest.includes('.') || has('--force', '--discard-changes') || short('f') ? 'discards uncommitted changes' : undefined
    case 'rm': return has('--force') || short('f') ? 'deletes files with git' : undefined
    case 'branch': case 'tag': return has('--delete', '--force') || short('dDfM') ? 'deletes or replaces git references' : undefined
    case 'stash': return names[0] === 'drop' || names[0] === 'clear' ? 'deletes stashed changes' : undefined
    case 'reflog': return names[0] === 'expire' || names[0] === 'delete' ? 'deletes git history' : undefined
    case 'rebase': return short('x') ? 'runs commands during a rebase' : undefined
    case 'config': return has('--get', '--get-all', '--list') || short('l') ? undefined : 'changes git configuration'
    case 'remote': return !names.length || names[0] === 'show' || names[0] === 'get-url' ? undefined : 'changes git remotes'
    case 'push':
      if (has('--delete', '--mirror', '--prune') || short('d') || names.some((a) => a.startsWith(':'))) return 'deletes remote git references'
      return names.some((a) => /:\/\/|@/.test(a)) ? 'pushes to an address that is not a configured remote' : undefined
  }
  return undefined
}

/** Judge one simple command by name and arguments. Path checks happen in permissions.ts. */
export function commandConcern(cmd: string, args: string[]): CommandConcern {
  const risks: string[] = []
  const done = (unknown = false): CommandConcern => ({ risks, unknown })
  const sub = args.find((a) => !a.startsWith('-')) || ''

  if (cmd === 'security') { risks.push('uses the Keychain'); return done(true) }
  if (cmd === 'find') {
    if (args.some((a) => /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(a))) risks.push('changes files or runs commands through find')
    return done()
  }
  if ((cmd === 'fd' && args.some((a) => /^(-[a-zA-Z]*[xX]|--exec(-batch)?)/.test(a))) || (cmd === 'rg' && args.some((a) => a.startsWith('--pre')))) {
    risks.push('runs commands through ' + cmd)
    return done()
  }
  if (cmd === 'awk' && args.some((a) => /system\s*\(|getline|print[^;]*>|\|/.test(a) || a === '-f')) { risks.push('runs commands or writes files through awk'); return done() }
  if (cmd === 'sed' && args.some((a) => !a.startsWith('-') && /(^|[;{}\d$/\n])\s*[wWe](\s|$)|\/[gpiI\d]*[we][gpiI\d]*(\s|$)/.test(a))) { risks.push('runs commands or writes files through sed'); return done() }
  if (cmd === 'tar' && args.some((a) => /^(--to-command|--checkpoint-action|--use-compress-program|-I)/.test(a))) { risks.push('runs commands through tar'); return done() }

  if (cmd === 'curl' || cmd === 'wget') {
    const sends = args.some((a, i) =>
      /^--(data|form|upload-file|request|json|config|netrc|post|body|method|execute|use-askpass|url-query|proxy)/.test(a) ||
      (a === '-e' && cmd === 'wget') || (cmd === 'curl' && /^-[a-zA-Z]*[dFTXKnx]/.test(a)) || /[$`]/.test(a) || /^file:/i.test(args[i]))
    if (sends) risks.push('sends data or uses a non-default network request')
    return done()
  }

  if (isInterpreter(cmd)) {
    if (args.length === 1 && /^(--version|-v|-V)$/.test(args[0])) return done()
    if (SHELLS.has(cmd) && args.some((a) => /^-[a-z]*c$/.test(a))) return done() // the inner command is analysed on its own
    const mod = args.indexOf('-m')
    if (cmd.startsWith('python') && mod >= 0 && PY_MODULES.has(args[mod + 1])) return done()
    const at = args.findIndex((a) => !a.startsWith('-'))
    const flags = at < 0 ? args : args.slice(0, at)
    const harmless = flags.every((a) => /^(--test(-\S+)?|--check|--no-warnings|--experimental-[\w-]+|-[euxB]+)$/.test(a) && !(a.includes('e') && !SHELLS.has(cmd) && !a.startsWith('--')))
    if (!harmless || (at < 0 && !flags.includes('--test'))) risks.push('runs inline code with ' + cmd)
    return done(cmd === 'osascript')
  }

  if (cmd === 'gh') {
    const words = args.filter((a) => !a.startsWith('-'))
    return done(!GH_READ.has(words[1] || words[0] || ''))
  }
  const allowed = SUBCOMMANDS[cmd]
  if (allowed) {
    if (cmd === 'git') {
      let i = 0
      while (i < args.length && args[i].startsWith('-')) {
        if (args[i] === '-C' || args[i] === '--git-dir' || args[i] === '--work-tree') i += 2
        else {
          if (args[i] === '-c' || args[i].startsWith('--config-env') || args[i].startsWith('--exec-path')) risks.push('overrides git configuration')
          i++
        }
      }
      const name = args[i] || ''
      const risk = gitRisk(name, args.slice(i + 1))
      if (risk) risks.push(risk)
      return done(!allowed.has(name))
    }
    if (args.some((a) => a === '-g' || a === '--global')) risks.push('changes globally installed packages')
    return done(!allowed.has(sub))
  }
  return done(!READERS.has(cmd) && !TOOLS.has(cmd))
}

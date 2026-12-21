// Offline metadata only. Callers supply the already-authorized inventory.
const concepts = new Map<string, string>()
for (const group of [
  'screenshot screenshots snapshot capture screengrab 截图',
  'browser chrome webpage website 浏览器',
  'navigate visit browse',
  'tabs tab',
  'session sessions conversation conversations chat chats thread threads',
  'start launch spawn create begin',
  'stop cancel terminate kill abort',
  'handoff delegate transfer',
  'notification notifications alert alerts notify ping',
  'schedule reminder remind cron timer recurring',
  'lsp references definition symbol symbols diagnostics usages',
  'worktree checkout isolation isolated',
  'terminal shell command bash cli',
  'search find lookup locate discover',
  'edit modify change update rewrite',
  'remove delete erase',
  'fetch download retrieve',
  'review audit inspect critique',
  'debug troubleshoot diagnose debugging fix repair',
  'bug bugs error errors failure failures',
  'test tests testing spec specs qa',
  'docs documentation readme document',
  'summarize summary recap digest condense',
  'translate translation localize localization',
  'spreadsheet spreadsheets excel xlsx csv',
  'slides presentation powerpoint pptx deck',
  'image images photo picture',
  'chart graph plot visualize visualization',
  'database sql db',
  'email mail inbox',
  'issue issues ticket tickets',
  'deploy deployment publish release ship',
  'security vulnerability vulnerabilities secure',
  'performance optimize optimization speed',
  'design layout ui interface'
]) {
  const words = group.split(' ')
  for (const word of words) concepts.set(word, words[0])
}

const filler = new Set('a an and are can could do for from how i in is it me my of on please the this to want with would you'.split(' '))

function tokens(value: string): string[] {
  return value.normalize('NFKC')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []
}

function intentTokens(text: string) {
  const words = tokens(text)
  const phrase = words.join(' ')
  if (/\b(screen shot|screen grab|picture of (the )?screen)\b/.test(phrase)) words.push('screenshot')
  if (/\b(pull request|merge request)\b/.test(phrase)) words.push('pr')
  if (/\b(hand off|pass along)\b/.test(phrase)) words.push('handoff')
  return words
}

function concept(word: string) {
  return concepts.get(word) || word
}

export function discover<T extends { name: string; description: string }>(
  items: T[], query: string, limit: unknown, semantic = true
): T[] {
  const max = Math.max(1, Math.min(Number(limit) || 5, 20))
  const exact = query.trim().toLowerCase()
  const words = semantic ? intentTokens(query).filter(w => !filler.has(w)) : exact.split(/\s+/).filter(Boolean)
  const terms = [...new Set(words)].slice(0, 32)

  function score(item: T) {
    const name = item.name.toLowerCase()
    if (name === exact) return Infinity
    const description = item.description.toLowerCase()
    if (!semantic) {
      return terms.reduce((sum, word) => sum + (name.includes(word) ? 2 : 0) + (description.includes(word) ? 1 : 0), 0)
    }
    const names = intentTokens(item.name)
    const details = intentTokens(item.description)
    const title = new Set(names.map(concept))
    const body = new Set(details.map(concept))
    let total = 0
    for (const word of terms) {
      const key = concept(word)
      if (names.includes(word)) total += 10
      else if (title.has(key)) total += 8
      else if (word.length >= 3 && name.includes(word)) total += 6
      else if (details.includes(word)) total += 5
      else if (body.has(key)) total += 3
      else if (word.length >= 3 && description.includes(word)) total += 1
    }
    return total
  }

  return items.map(item => ({ item, score: score(item) }))
    .filter(hit => hit.score > 0)
    .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name, 'en'))
    .slice(0, max)
    .map(hit => hit.item)
}

const assert = require('node:assert/strict')
const { test } = require('node:test')
require('sucrase/register/ts')
const { outsideFiles } = require('../src/components/code/outsideFiles')

test('the Changes panel lists edits outside the session folder, once each', () => {
  const call = (name, file_path, status = 'done') => ({ name, status, input: { file_path } })
  const messages = [{ toolCalls: [
    call('Write', '/home/u/.nimbus/mods/x/plugin.json'), call('Edit', '/home/u/.nimbus/mods/x/plugin.json'),
    call('Edit', '/work/repo/src/a.ts'), call('Write', 'src/b.ts'), call('Write', '../other/c.ts'),
    call('Write', '/work/repo-two/d.ts'), call('Write', '/tmp/failed', 'error'), call('Read', '/etc/hosts'), call('Write', '~/notes.md')
  ] }, {}]
  assert.deepEqual(outsideFiles(messages, '/work/repo/'), ['/home/u/.nimbus/mods/x/plugin.json', '/work/other/c.ts', '/work/repo-two/d.ts', '~/notes.md'])
  assert.deepEqual(outsideFiles(messages, ''), [])
  assert.deepEqual(outsideFiles(messages, 'ssh://host/repo'), [])
})

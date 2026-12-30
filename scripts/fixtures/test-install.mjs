import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { runScript, SCRIPTS } from '../lib/run.mjs'

const root = join(process.argv[2], 'test client', 'skills')
const backups = join(process.argv[2], 'test backups')
const name = 'buildify-workflow-dev'
const dest = join(root, name)
const read = file => readFileSync(file, 'utf8')
function run(mode, expected) {
  const result = runScript('install-local.mjs', [mode, dest, backups])
  assert.equal(result.status, expected, result.output)
}

run('--check', 1)
run('--apply', 0)
run('--check', 0)
const local = JSON.parse(execFileSync(process.execPath, [join(dest, 'scripts/update-check.mjs'), '--local']))
assert.equal(local.current, JSON.parse(read(join(SCRIPTS, '../version.json'))).version)
assert.equal(local.checked, 'skipped')
// 安装快照必须从入口可达每份主题指南，且链接不能落到源码或备份。
const visited = new Set()
function walk(file) {
  if (visited.has(file)) return
  visited.add(file)
  for (const [, target] of read(file).matchAll(/\]\(([^)#\s]+\.md)(?:#[^)]*)?\)/g)) {
    if (target.includes('://')) continue
    const linked = resolve(dirname(file), target)
    assert.ok(!relative(dest, linked).startsWith('..'), linked)
    if (linked !== join(dest, 'install.md')) walk(linked)
  }
}
walk(join(dest, 'SKILL.md'))
for (const file of readdirSync(join(dest, 'reference'))) assert.ok(visited.has(join(dest, 'reference', file)), file)
const guide = join(dest, 'scripts/guide.mjs')
const section = execFileSync(process.execPath, [guide, 'recipes', '2'], { cwd: root, encoding: 'utf8' })
assert.ok(read(join(dest, 'reference/recipes.md')).includes(section.trim()))
assert.ok(section.includes('/orders/:id') && !section.includes('/check'))
assert.equal(runScript('guide.mjs', ['../install']).status, 3)
assert.equal(runScript('guide.mjs', ['recipes', '不存在']).status, 3)
const old = `${name}.bak-20261230180641`
const legacy = 'buildify-flow-dev'
for (const entry of [old, legacy]) {
  mkdirSync(join(root, entry))
  writeFileSync(join(root, entry, 'SKILL.md'), `---\nname: ${entry === old ? name : legacy}\n---\n`)
}
writeFileSync(join(root, legacy, 'install.md'), 'https://github.com/buildify-bundles/buildify-workflow-dev-skill')
writeFileSync(join(dest, 'reference/design.md'), '本地定制')
run('--check', 1)
run('--apply', 0)
assert.deepEqual(readdirSync(root), [name])
assert.ok(readdirSync(backups).some(dir => {
  const saved = readdirSync(join(backups, dir))
  return saved.includes(old) && saved.includes(legacy) && read(join(backups, dir, name, 'reference/design.md')) === '本地定制'
}))
const previous = readdirSync(backups)
run('--apply', 0)
assert.deepEqual(readdirSync(backups), previous)
writeFileSync(join(dest, 'version.json'), '{"version":"999.0.0"}')
run('--apply', 3)
assert.equal(JSON.parse(read(join(dest, 'version.json'))).version, '999.0.0')
mkdirSync(join(root, 'custom'))
writeFileSync(join(root, 'custom/SKILL.md'), read(join(dest, 'SKILL.md')))
run('--apply', 1)
assert.deepEqual(readdirSync(backups), previous)

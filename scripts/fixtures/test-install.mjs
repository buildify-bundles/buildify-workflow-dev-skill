import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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

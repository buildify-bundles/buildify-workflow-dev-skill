#!/usr/bin/env node
/**
 * 从本脚本所在的副本安装，包含尚未提交的修改。只操作指定客户端的一个 skills 目录。
 * node scripts/install-local.mjs --check <目标目录>
 * node scripts/install-local.mjs --apply <目标目录> [备份根目录]
 * 退出码 0 一致且唯一，1 待更新或有冲突，3 参数、文件或安装失败。
 */
import { execFileSync } from 'node:child_process'
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, renameSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { printHelp } from './lib/help.mjs'

const name = 'buildify-workflow-dev'
const source = dirname(dirname(fileURLToPath(import.meta.url)))
const read = (dir, file) => readFileSync(join(dir, file), 'utf8')
const inside = (dir, parent) => dir === parent || dir.startsWith(parent + sep)

function skillName(dir) {
  if (!existsSync(join(dir, 'SKILL.md'))) return null
  const header = read(dir, 'SKILL.md').split(/^---\s*$/m)[1] ?? ''
  return /^name:\s*['"]?([-\w]+)['"]?\s*$/m.exec(header)?.[1]
}

function version(dir) {
  if (!existsSync(join(dir, 'version.json'))) return null
  const value = JSON.parse(read(dir, 'version.json')).version
  if (!/^\d+\.\d+\.\d+$/.test(value)) throw new Error(`版本号无效：${dir}`)
  return value
}

function newer(left, right) {
  const parts = right.split('.').map(Number)
  for (const [i, part] of left.split('.').map(Number).entries()) {
    if (part !== parts[i]) return part > parts[i]
  }
  return false
}

function packageFiles() {
  const files = read(source, 'install-files.txt').trim().split(/\r?\n/)
  for (const required of ['SKILL.md', 'version.json', 'install-files.txt', 'scripts/install-local.mjs']) {
    if (!files.includes(required)) throw new Error(`安装清单缺少 ${required}`)
  }
  for (const file of files) {
    if (!/^[\w./-]+$/.test(file) || file.startsWith('/') || file.includes('..') ||
        !lstatSync(join(source, file)).isFile() || !inside(realpathSync(join(source, file)), source)) {
      throw new Error(`安装清单路径无效：${file}`)
    }
  }
  return files
}

function differences(dir, files) {
  return files.filter(file => {
    const target = join(dir, file)
    return !existsSync(target) || !lstatSync(target).isFile() ||
      !readFileSync(target).equals(readFileSync(join(source, file)))
  })
}

function checkOrigin(dir) {
  if (!existsSync(join(dir, '.git'))) return
  const remote = execFileSync('git', ['-C', dir, 'config', '--get', 'remote.origin.url'], { encoding: 'utf8' }).trim()
  if (!/^(?:https:\/\/|git@|ssh:\/\/git@)(?:github\.com[:/]buildify-bundles|gitee\.com[:/]buildify)\/buildify-workflow-dev-skill(?:\.git)?\/?$/.test(remote)) {
    throw new Error(`来源不同，保留原目录：${dir}`)
  }
}

function conflicts(root) {
  const archives = []
  const unknown = []
  if (!existsSync(root)) return { archives, unknown }
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === name || (!entry.isDirectory() && !entry.isSymbolicLink())) continue
    const dir = join(root, entry.name)
    const declared = skillName(dir)
    const legacy = declared === 'buildify-flow-dev' && entry.name === declared
    if (declared !== name && !legacy) continue
    const backup = /^buildify-workflow-dev\.bak-\d{14}$/.test(entry.name)
    const predecessor = legacy && existsSync(join(dir, 'install.md')) &&
      read(dir, 'install.md').includes('github.com/buildify-bundles/buildify-workflow-dev-skill')
    if (entry.isDirectory() && (backup || predecessor)) archives.push(dir)
    else unknown.push(dir)
  }
  return { archives, unknown }
}

function install(dest, backupRoot, files, replace, archives) {
  const root = dirname(dest)
  if (inside(backupRoot, root) || inside(backupRoot, source) || inside(source, root) || inside(root, source)) {
    throw new Error('请从扫描目录外的源码执行安装，并把备份放在源码和 skills 目录之外')
  }
  mkdirSync(root, { recursive: true })
  mkdirSync(backupRoot, { recursive: true, mode: 0o700 })
  const actualRoot = realpathSync(root)
  const actualBackup = realpathSync(backupRoot)
  if (inside(actualBackup, actualRoot) || inside(actualBackup, source) || inside(source, actualRoot) || inside(actualRoot, source)) {
    throw new Error('符号链接指向重叠的扫描目录、源码或备份目录')
  }
  const backup = mkdtempSync(join(backupRoot, `${basename(dirname(root))}-`))
  const stage = join(backup, 'staging')
  console.log(`备份目录：${backup}`)
  if (replace) {
    for (const file of files) {
      mkdirSync(dirname(join(stage, file)), { recursive: true })
      copyFileSync(join(source, file), join(stage, file))
    }
    if (differences(stage, files).length) throw new Error('暂存文件校验失败')
  }
  const moves = []
  const move = (from, to) => {
    renameSync(from, to)
    moves.push([from, to])
  }
  try {
    for (const dir of archives) move(dir, join(backup, basename(dir)))
    if (replace) {
      if (existsSync(dest)) move(dest, join(backup, name))
      move(stage, dest)
    }
    const remaining = conflicts(root)
    if (differences(dest, files).length || remaining.archives.length || remaining.unknown.length) {
      throw new Error('安装后文件或唯一性校验失败')
    }
  } catch (error) {
    for (const [from, to] of moves.reverse()) renameSync(to, from)
    throw error
  }
}

function main() {
  const [mode, path, archiveDir, ...extra] = process.argv.slice(2)
  if (mode === '--help' || mode === '-h') printHelp(import.meta.url)
  if (!['--check', '--apply'].includes(mode) || !path || extra.length) throw new Error('用 --help 查看用法')
  const dest = resolve(path)
  const root = dirname(dest)
  if (basename(dest) !== name || basename(root) !== 'skills') throw new Error(`目标应为 …/skills/${name}`)
  const latest = version(source)
  if (skillName(source) !== name || !latest) throw new Error('请核对源目录的 SKILL.md 和 version.json')
  const files = packageFiles()
  const current = version(dest)
  const changed = differences(dest, files)
  const { archives, unknown } = conflicts(root)
  console.log(`来源 ${latest}：${source}\n目标 ${current ?? '无版本'}：${dest}`)
  if (changed.length) console.log(`有差异或缺少 ${changed.length} 个文件：${changed.slice(0, 5).join('、')}`)
  for (const dir of archives) console.log(`待移出扫描目录：${dir}`)
  for (const dir of unknown) console.log(`其他同名入口，需核对：${dir}`)
  if (unknown.length || (mode === '--check' && (changed.length || archives.length))) return 1
  if (mode === '--apply' && (changed.length || archives.length)) {
    if (current && newer(current, latest)) throw new Error('目标版本更高，已取消降级')
    if (existsSync(dest) && (!lstatSync(dest).isDirectory() || skillName(dest) !== name)) {
      throw new Error('目标是链接或其他目录，请核对后再安装')
    }
    for (const dir of [dest, ...archives]) checkOrigin(dir)
    const backupRoot = resolve(archiveDir ?? join(homedir(), '.local/share/buildify/skill-backups'))
    install(dest, backupRoot, files, changed.length > 0, archives)
  }
  console.log(`已核对 ${latest}：${files.length} 个文件一致，目标 skills 目录仅一个入口`)
  return 0
}

try {
  process.exitCode = main()
} catch (error) {
  console.error(`install-local: ${error.message}`)
  process.exitCode = 3
}

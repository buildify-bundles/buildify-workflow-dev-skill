#!/usr/bin/env node
/**
 * 按标题读取本技能的本地参考，无需 CLI 或联网。
 * node scripts/guide.mjs recipes 2
 * node scripts/guide.mjs expressions 速查
 * 省略标题列目录，省略文档名列可用文档。标题不唯一时列候选并退出 3。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { docSections, matchSections } from './lib/catalog-store.mjs'
import { printHelp } from './lib/help.mjs'

const root = new URL('../reference/', import.meta.url)
const [name, ...words] = process.argv.slice(2)
if (name === '--help' || name === '-h') printHelp(import.meta.url)
const docs = readdirSync(root).filter(file => file.endsWith('.md')).map(file => file.slice(0, -3))
if (!docs.includes(name)) {
  console.log(docs.join('  '))
  if (name) process.exitCode = 3
} else {
  const content = readFileSync(new URL(`${name}.md`, root), 'utf8')
  const sections = docSections(content).filter(item => item.level >= 2)
  const query = words.join(' ').trim()
  const exact = sections.filter(item => item.title === query || item.title.startsWith(`${query}. `))
  const hits = exact.length ? exact : matchSections(sections, query)
  if (!sections.length && !query) console.log(content.trimEnd())
  else if (query && hits.length === 1) console.log(hits[0].text)
  else {
    if (query) {
      console.error(hits.length ? '标题不唯一，请缩小范围' : '未找到该节，请核对目录')
      process.exitCode = 3
    }
    console.log((hits.length ? hits : sections).map(s => s.title).join('\n'))
  }
}

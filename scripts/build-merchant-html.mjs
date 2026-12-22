#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PAGES = [
  { markdown: 'fiat-payin.md', html: 'fiat-payin-merchant-api.html' },
  { markdown: 'fiat-payout.md', html: 'fiat-payout-merchant-api.html' },
]
const USAGE = `Usage: node scripts/build-merchant-html.mjs [--check] [--date=YYYY-MM-DD]

Renders fiat-payin.md and fiat-payout.md into the <main> of the matching *-merchant-api.html.
The page head and the sidebar are kept from the existing HTML file; edit them there.

  --check            compare only, exit 1 when a page is out of date
  --date=YYYY-MM-DD  update the revision date shown in the sidebar
`

const MAIN_OPEN = '<main class="main">'
const MAIN_CLOSE = '</main>'
const REVISION = /修订稿 · \d{4}-\d{2}-\d{2}/
const HEADING = /^(#{1,4}) (.+?)(?:\s*\{#([\w-]+)\})?$/
const ENDPOINT = /^(GET|POST) (\/\S+)$/
const LIST_ITEM = /^(\s*)(-|\d+\.) (.*)$/
const FENCE = /^```/
const TABLE_ROW = /^\|.*\|$/
const HEADING_TAGS = { 1: 'h2', 2: 'h2', 3: 'h3', 4: 'h4' }

function escapeHtml(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function inlineMarkup(text) {
  return escapeHtml(text)
    .replace(/\[(.+?)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
}

function renderInline(text) {
  const codes = []
  const withoutCode = text.replace(/`([^`]+)`/g, (_, code) => `\u0000${codes.push(code) - 1}\u0000`)
  return inlineMarkup(withoutCode).replace(/\u0000(\d+)\u0000/g, (_, index) => `<code>${escapeHtml(codes[index])}</code>`)
}

function renderHeading([, hashes, title, id]) {
  const tag = HEADING_TAGS[hashes.length]
  const anchor = hashes.length === 1 ? 'overview' : id
  const spaced = title.replace(/^(\d+)\.(?=\S)/, '$1. ')
  return `<${tag}${anchor ? ` id="${anchor}"` : ''}>${renderInline(spaced)}</${tag}>`
}

function renderEndpoint([, method, path]) {
  return `<div class="path"><span class="method${method === 'GET' ? ' get' : ''}">${method}</span>${path}</div>`
}

function splitCells(row) {
  return row.slice(1, -1).split(/(?<!\\)\|/).map((cell) => renderInline(cell.trim().replaceAll('\\|', '|')))
}

function renderTable(rows) {
  const [header, , ...body] = rows.map(splitCells)
  const headCells = header.map((cell) => `<th>${cell}</th>`).join('')
  const bodyRows = body.map((cells) => `    <tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`)
  return ['<table>', `  <thead><tr>${headCells}</tr></thead>`, '  <tbody>', ...bodyRows, '  </tbody>', '</table>'].join('\n')
}

function renderList(items) {
  const [{ indent, ordered }] = items
  const tag = ordered ? 'ol' : 'ul'
  let html = ''
  for (let index = 0; index < items.length;) {
    const nestedEnd = items.findIndex((item, position) => position > index && item.indent <= indent)
    const end = nestedEnd === -1 ? items.length : nestedEnd
    const nested = items.slice(index + 1, end)
    html += `<li>${renderInline(items[index].text)}${nested.length ? renderList(nested) : ''}</li>`
    index = end
  }
  return `<${tag}>${html}</${tag}>`
}

function takeWhile(lines, start, matches) {
  let end = start
  while (end < lines.length && matches(lines[end])) {
    end += 1
  }
  return lines.slice(start, end)
}

function renderFence(lines, start) {
  const code = takeWhile(lines, start + 1, (line) => !FENCE.test(line))
  return { html: `<pre>${escapeHtml(code.join('\n'))}</pre>`, consumed: code.length + 2 }
}

function renderBlock(lines, start, isLead) {
  const line = lines[start]
  if (FENCE.test(line)) {
    return renderFence(lines, start)
  }
  if (line === '---') {
    return { html: '<hr>', consumed: 1 }
  }
  if (HEADING.test(line)) {
    return { html: renderHeading(line.match(HEADING)), consumed: 1 }
  }
  if (ENDPOINT.test(line)) {
    return { html: renderEndpoint(line.match(ENDPOINT)), consumed: 1 }
  }
  if (line.startsWith('> ')) {
    return { html: `<p class="lead">${renderInline(line.slice(2))}</p>`, consumed: 1 }
  }
  if (TABLE_ROW.test(line)) {
    const rows = takeWhile(lines, start, (row) => TABLE_ROW.test(row))
    return { html: renderTable(rows), consumed: rows.length }
  }
  if (LIST_ITEM.test(line)) {
    const rows = takeWhile(lines, start, (row) => LIST_ITEM.test(row))
    const items = rows.map((row) => row.match(LIST_ITEM))
      .map(([, spaces, marker, text]) => ({ indent: spaces.length, ordered: marker !== '-', text }))
    return { html: renderList(items), consumed: rows.length }
  }
  return { html: `<p${isLead ? ' class="lead"' : ''}>${renderInline(line)}</p>`, consumed: 1 }
}

function renderMarkdown(markdown) {
  const lines = markdown.split('\n').map((line) => line.trimEnd())
  const blocks = []
  for (let index = 0; index < lines.length;) {
    if (lines[index] === '') {
      index += 1
      continue
    }
    const { html, consumed } = renderBlock(lines, index, blocks.length === 1)
    blocks.push(html)
    index += consumed
  }
  return blocks.join('\n')
}

function brokenAnchors(html) {
  const anchors = new Set([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id))
  return [...html.matchAll(/ href="#([^"]+)"/g)].map(([, id]) => id).filter((id) => !anchors.has(id))
}

function buildPage({ markdown, html }, date) {
  const current = readFileSync(resolve(ROOT, html), 'utf8')
  const shellEnd = current.indexOf(MAIN_OPEN) + MAIN_OPEN.length
  const shell = date ? current.slice(0, shellEnd).replace(REVISION, `修订稿 · ${date}`) : current.slice(0, shellEnd)
  const body = renderMarkdown(readFileSync(resolve(ROOT, markdown), 'utf8'))
  const next = `${shell}\n\n${body}\n\n${current.slice(current.indexOf(MAIN_CLOSE))}`
  return { html, current, next, broken: brokenAnchors(next) }
}

function parseArgs(args) {
  const known = args.every((arg) => arg === '--check' || /^--date=\d{4}-\d{2}-\d{2}$/.test(arg))
  if (!known) {
    process.stderr.write(USAGE)
    process.exit(2)
  }
  return { checkOnly: args.includes('--check'), date: args.find((arg) => arg.startsWith('--date='))?.slice('--date='.length) }
}

function main() {
  const { checkOnly, date } = parseArgs(process.argv.slice(2))
  const pages = PAGES.map((page) => buildPage(page, date))
  const broken = pages.filter((page) => page.broken.length > 0)
  if (broken.length > 0) {
    broken.forEach((page) => process.stderr.write(`${page.html}: missing anchors ${page.broken.join(', ')}\n`))
    process.exit(1)
  }
  const outdated = pages.filter((page) => page.current !== page.next)
  if (checkOnly) {
    outdated.forEach((page) => process.stderr.write(`${page.html}: out of date\n`))
    process.exit(outdated.length > 0 ? 1 : 0)
  }
  outdated.forEach((page) => writeFileSync(resolve(ROOT, page.html), page.next))
  process.stdout.write(`${outdated.length} page(s) updated\n`)
}

main()

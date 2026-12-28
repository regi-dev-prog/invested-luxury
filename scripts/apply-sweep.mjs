/**
 * Apply a weekly sweep file (ops/sweeps/YYYY-MM-DD.json) to Sanity as DRAFTS.
 *
 * Nothing is ever published by this script. Each change lands in the
 * document's draft (drafts.<id>); Regi reviews and clicks Publish in Studio.
 *
 *   node scripts/apply-sweep.mjs --check ops/sweeps/2026-11-30.json   # read-only
 *   node scripts/apply-sweep.mjs --apply ops/sweeps/2026-11-30.json   # writes drafts
 *
 * Change types (see ops/sweeps/README.md for the full format):
 *   article_text   replace one exact string in an article's body (or a top-level
 *                  string field such as excerpt). The string must occur exactly once.
 *   product_price  set a product's price and priceLastVerified, and append to
 *                  priceHistory.
 *   table_cell     replace one cell of a table block in an article's body. The row is
 *                  matched by its first cell, the column by its header (first row),
 *                  and `find` must equal the cell's current text.
 *   link_add       turn a piece of existing body text into a link. `find` is a
 *                  sentence fragment that occurs exactly once in one unformatted
 *                  span; `anchor` is the part of it that becomes the link.
 *   block_insert   insert new paragraphs/headings after the block that contains
 *                  `after` (which must match exactly one block). Each new block is
 *                  {style, text}, where text is a string or an array of strings
 *                  and {text, href} link parts.
 *   product_link   replace one entry of a product's affiliateLinks. The entry is the
 *                  one whose url equals `findUrl`; it gets `url` and, if given,
 *                  `label`, `retailer`, `retailerName`, `isResale`.
 *
 * An article that receives a change marked substantive gets updatedAt set to
 * the apply time, which also feeds the sitemap lastmod.
 */
import fs from 'node:fs'
import {createClient} from '@sanity/client'

import {fileURLToPath} from 'node:url'

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])
const args = process.argv.slice(2)
const APPLY = args.includes('--apply')
const files = args.filter((a) => !a.startsWith('--'))

const token = process.env.SANITY_API_TOKEN || process.env.SANITY_TOKEN
const client = createClient({
  projectId: process.env.NEXT_PUBLIC_SANITY_PROJECT_ID || '4b3ap7pf',
  dataset: process.env.NEXT_PUBLIC_SANITY_DATASET || 'production',
  token,
  apiVersion: '2024-01-01',
  useCdn: false,
  perspective: 'raw',
})

const SYSTEM_FIELDS = ['_rev', '_createdAt', '_updatedAt']
const key = () => Math.random().toString(36).slice(2, 14)

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

export function validateChange(c) {
  const errs = []
  if (!['article_text', 'product_price', 'table_cell', 'link_add', 'block_insert', 'product_link'].includes(c.type)) errs.push(`unknown type "${c.type}"`)
  if (!c.source || !/^https?:\/\//.test(c.source)) errs.push('source must be a URL')
  if (!c.capturedAt || !/^\d{4}-\d{2}-\d{2}$/.test(c.capturedAt)) errs.push('capturedAt must be YYYY-MM-DD')
  if (!c.reason) errs.push('reason is required')
  if (c.type === 'article_text') {
    if (!c.article) errs.push('article (slug) is required')
    if (!c.find || typeof c.find !== 'string') errs.push('find is required')
    if (typeof c.replace !== 'string') errs.push('replace is required')
    if (c.find === c.replace) errs.push('find and replace are identical')
    if (/—/.test(c.replace || '')) errs.push('replace contains an em dash')
  }
  if (c.type === 'table_cell') {
    if (!c.article) errs.push('article (slug) is required')
    if (!c.row || typeof c.row !== 'string') errs.push('row (first cell text) is required')
    if (!c.column || typeof c.column !== 'string') errs.push('column (header text) is required')
    if (typeof c.find !== 'string') errs.push('find (current cell text) is required')
    if (typeof c.replace !== 'string') errs.push('replace is required')
    if (c.find === c.replace) errs.push('find and replace are identical')
    if (/—/.test(c.replace || '')) errs.push('replace contains an em dash')
  }
  if (c.type === 'link_add') {
    if (!c.article) errs.push('article (slug) is required')
    if (!c.find || typeof c.find !== 'string') errs.push('find is required')
    if (!c.anchor || typeof c.anchor !== 'string') errs.push('anchor is required')
    else if (typeof c.find === 'string' && countIn(c.find, c.anchor) !== 1) errs.push('anchor must occur exactly once inside find')
    if (!validHref(c.href)) errs.push('href must be an https URL or a site path starting with /')
  }
  if (c.type === 'block_insert') {
    if (!c.article) errs.push('article (slug) is required')
    if (!c.after || typeof c.after !== 'string') errs.push('after (text of the block to insert after) is required')
    if (!Array.isArray(c.blocks) || !c.blocks.length) errs.push('blocks must be a non-empty array')
    for (const [n, b] of (Array.isArray(c.blocks) ? c.blocks : []).entries()) {
      if (!BLOCK_STYLES.includes(b?.style)) errs.push(`blocks[${n}].style must be one of ${BLOCK_STYLES.join(', ')}`)
      const parts = blockParts(b)
      if (!parts.length || !parts.map((p) => p.text).join('').trim()) errs.push(`blocks[${n}].text is empty`)
      for (const p of parts) {
        if (typeof p.text !== 'string') errs.push(`blocks[${n}] has a part without text`)
        if (/—/.test(p.text || '')) errs.push(`blocks[${n}] contains an em dash`)
        if (p.href !== undefined && !validHref(p.href)) errs.push(`blocks[${n}] has an invalid href`)
      }
    }
  }
  if (c.type === 'product_link') {
    if (!c.product) errs.push('product (_id) is required')
    if (!c.findUrl || typeof c.findUrl !== 'string') errs.push('findUrl (current link url) is required')
    if (!c.url || !/^https:\/\//.test(c.url)) errs.push('url must be an https URL')
    if (c.findUrl === c.url) errs.push('findUrl and url are identical')
    for (const f of ['label', 'retailerName']) if (/—/.test(c[f] || '')) errs.push(`${f} contains an em dash`)
  }
  if (c.type === 'product_price') {
    if (!c.product) errs.push('product (_id) is required')
    if (typeof c.price !== 'number' || !(c.price > 0)) errs.push('price must be a positive number')
  }
  return errs
}

const BLOCK_STYLES = ['normal', 'h2', 'h3']
const validHref = (h) => typeof h === 'string' && (/^https:\/\/[^\s]+$/.test(h) || /^\/[^\s]*$/.test(h))
const blockParts = (b) =>
  (Array.isArray(b?.text) ? b.text : [b?.text]).map((p) => (typeof p === 'string' ? {text: p} : p || {}))
const blockText = (block) =>
  block?._type === 'block' ? (block.children || []).map((ch) => (typeof ch.text === 'string' ? ch.text : '')).join('') : ''

// "Already applied" is only trusted when the replacement text is distinctive
// enough that finding it is not a coincidence (a short string like "x" or
// "$249" appears all over an article).
const MIN_ALREADY_LEN = 12
const looksApplied = (text, replace) => replace.length >= MIN_ALREADY_LEN && countIn(text, replace) === 1

function countIn(haystack, needle) {
  let n = 0
  let i = haystack.indexOf(needle)
  while (i !== -1) {
    n++
    i = haystack.indexOf(needle, i + needle.length)
  }
  return n
}

/**
 * Replace `find` with `replace` in a document. Returns {doc, status, detail}.
 * status: 'ok' | 'already' | 'missing' | 'ambiguous' | 'split'
 */
export function replaceInDoc(doc, field, find, replace) {
  const next = structuredClone(doc)

  if (field !== 'body') {
    const parts = field.split('.')
    let obj = next
    for (const p of parts.slice(0, -1)) obj = obj?.[p]
    const last = parts[parts.length - 1]
    const val = obj?.[last]
    if (typeof val !== 'string') return {doc, status: 'missing', detail: `field ${field} is not a string`}
    const n = countIn(val, find)
    if (n === 0) {
      return looksApplied(val, replace)
        ? {doc, status: 'already', detail: 'replacement text already present'}
        : {doc, status: 'missing', detail: 'text not found'}
    }
    if (n > 1) return {doc, status: 'ambiguous', detail: `found ${n} times`}
    obj[last] = val.replace(find, replace)
    return {doc: next, status: 'ok'}
  }

  const spans = []
  for (const block of next.body || []) {
    if (block?._type !== 'block') continue
    for (const child of block.children || []) {
      if (child?._type === 'span' && typeof child.text === 'string') spans.push(child)
    }
  }
  const total = spans.reduce((s, sp) => s + countIn(sp.text, find), 0)
  if (total === 0) {
    const fullText = spans.map((s) => s.text).join('')
    if (fullText.includes(find)) {
      return {doc, status: 'split', detail: 'text crosses formatting (bold/link); edit by hand'}
    }
    const already = looksApplied(spans.map((s) => s.text).join('\n'), replace)
    return already
      ? {doc, status: 'already', detail: 'replacement text already present'}
      : {doc, status: 'missing', detail: 'text not found'}
  }
  if (total > 1) return {doc, status: 'ambiguous', detail: `found ${total} times; make "find" longer`}
  const span = spans.find((s) => s.text.includes(find))
  span.text = span.text.replace(find, replace)
  return {doc: next, status: 'ok'}
}

/**
 * Replace one cell in a table block of the body. The row is the one whose first
 * cell equals `row`; the column is the header (first row) cell equal to `column`.
 * Returns {doc, status, detail} with the same statuses as replaceInDoc.
 */
export function replaceTableCell(doc, {row, column, find, replace}) {
  const next = structuredClone(doc)
  const hits = []
  for (const block of next.body || []) {
    if (block?._type !== 'table' || !Array.isArray(block.rows) || !block.rows.length) continue
    const header = block.rows[0]?.cells || []
    const col = header.findIndex((h) => String(h).trim() === column)
    if (col === -1) continue
    for (const r of block.rows.slice(1)) {
      if (Array.isArray(r?.cells) && String(r.cells[0]).trim() === row) hits.push({r, col})
    }
  }
  if (!hits.length) return {doc, status: 'missing', detail: `no table row "${row}" with column "${column}"`}
  // Several rows can share a first cell (e.g. one product in two materials).
  // Then the current value (find) or the new value (replace, for re-runs) picks the row.
  const narrowed = hits.length > 1 ? hits.filter(({r, col}) => r.cells[col] === find || r.cells[col] === replace) : hits
  if (narrowed.length !== 1) return {doc, status: 'ambiguous', detail: `found ${hits.length} matching rows`}
  const {r, col} = narrowed[0]
  const current = r.cells[col]
  if (current === replace) return {doc, status: 'already', detail: 'cell already has the new value'}
  if (current !== find) return {doc, status: 'missing', detail: `cell is "${current}", expected "${find}"`}
  r.cells[col] = replace
  return {doc: next, status: 'ok'}
}

/**
 * Turn `anchor` (a part of `find`) into a link to `href`. `find` must sit in one
 * span that has no formatting, and occur exactly once in the body.
 */
export function addLink(doc, {find, anchor, href}) {
  const next = structuredClone(doc)
  const hits = []
  let alreadyLinked = false
  for (const block of next.body || []) {
    if (block?._type !== 'block') continue
    const linkKeys = new Set((block.markDefs || []).filter((m) => m._type === 'link' && m.href === href).map((m) => m._key))
    if (blockText(block).includes(find)) {
      for (const ch of block.children || []) {
        if (ch.text === anchor && (ch.marks || []).some((m) => linkKeys.has(m))) alreadyLinked = true
      }
    }
    for (const [idx, ch] of (block.children || []).entries()) {
      if (ch?._type === 'span' && typeof ch.text === 'string' && ch.text.includes(find)) hits.push({block, idx, ch})
    }
  }
  if (alreadyLinked) return {doc, status: 'already', detail: 'anchor already links to this href'}
  if (!hits.length) {
    const crosses = (next.body || []).some((b) => blockText(b).includes(find))
    return crosses
      ? {doc, status: 'split', detail: 'text crosses formatting (bold/link); edit by hand'}
      : {doc, status: 'missing', detail: 'text not found'}
  }
  if (hits.length > 1 || countIn(hits[0].ch.text, find) > 1) return {doc, status: 'ambiguous', detail: 'found more than once; make "find" longer'}
  const {block, idx, ch} = hits[0]
  if ((ch.marks || []).length) return {doc, status: 'split', detail: 'text already has formatting; edit by hand'}
  const start = ch.text.indexOf(find) + find.indexOf(anchor)
  const before = ch.text.slice(0, start)
  const after = ch.text.slice(start + anchor.length)
  const markKey = `lnk${key()}`
  const pieces = []
  if (before) pieces.push({...ch, text: before})
  pieces.push({_key: key(), _type: 'span', marks: [markKey], text: anchor})
  if (after) pieces.push({_key: key(), _type: 'span', marks: [], text: after})
  block.children.splice(idx, 1, ...pieces)
  block.markDefs = [...(block.markDefs || []), {_key: markKey, _type: 'link', href}]
  return {doc: next, status: 'ok'}
}

/**
 * Insert new text blocks after the one block whose text contains `after`.
 */
export function insertBlocks(doc, {after, blocks}) {
  const next = structuredClone(doc)
  const body = next.body || []
  const firstText = blockParts(blocks[0]).map((p) => p.text).join('')
  if (body.some((b) => blockText(b) === firstText)) return {doc, status: 'already', detail: 'first new block already present'}
  const at = body.map((b, i) => (blockText(b).includes(after) ? i : -1)).filter((i) => i !== -1)
  if (!at.length) return {doc, status: 'missing', detail: 'anchor block not found'}
  if (at.length > 1) return {doc, status: 'ambiguous', detail: `"after" matches ${at.length} blocks; make it longer`}
  const built = blocks.map((b) => {
    const markDefs = []
    const children = blockParts(b).map((p) => {
      if (!p.href) return {_key: key(), _type: 'span', marks: [], text: p.text}
      const markKey = `lnk${key()}`
      markDefs.push({_key: markKey, _type: 'link', href: p.href})
      return {_key: key(), _type: 'span', marks: [markKey], text: p.text}
    })
    return {_key: key(), _type: 'block', style: b.style, markDefs, children}
  })
  body.splice(at[0] + 1, 0, ...built)
  return {doc: next, status: 'ok', detail: `${built.length} block(s) inserted`}
}

/**
 * Replace one affiliateLinks entry of a product, matched by its current url.
 * Returns {doc, status, detail} with the same statuses as replaceInDoc.
 */
export function replaceProductLink(doc, {findUrl, url, label, retailer, retailerName, isResale}) {
  const next = structuredClone(doc)
  const links = Array.isArray(next.affiliateLinks) ? next.affiliateLinks : []
  const hits = links.filter((l) => l?.url === findUrl)
  if (!hits.length) {
    return links.some((l) => l?.url === url)
      ? {doc, status: 'already', detail: 'new url already present'}
      : {doc, status: 'missing', detail: 'no affiliate link with that url'}
  }
  if (hits.length > 1) return {doc, status: 'ambiguous', detail: `found ${hits.length} links with that url`}
  const link = hits[0]
  link.url = url
  if (label !== undefined) link.label = label
  if (retailer !== undefined) link.retailer = retailer
  if (retailerName !== undefined) link.retailerName = retailerName
  if (isResale !== undefined) link.isResale = isResale
  return {doc: next, status: 'ok'}
}

export function applyPrice(doc, {price, capturedAt, source}) {
  const next = structuredClone(doc)
  if (next.price === price && next.priceLastVerified === capturedAt) {
    return {doc, status: 'already'}
  }
  const old = next.price
  next.price = price
  next.priceLastVerified = capturedAt
  next.priceHistory = [
    ...(next.priceHistory || []),
    {_key: key(), _type: 'object', price, date: capturedAt, note: `sweep: ${source}`},
  ]
  return {doc: next, status: 'ok', detail: old === price ? 're-verified, unchanged' : `${old} -> ${price}`}
}

// ---------------------------------------------------------------------------
// Sanity I/O
// ---------------------------------------------------------------------------

async function loadPair(filter, params) {
  const docs = await client.fetch(`*[${filter}]`, params)
  const published = docs.find((d) => !d._id.startsWith('drafts.'))
  const draft = docs.find((d) => d._id.startsWith('drafts.'))
  return {published, draft}
}

async function writeDraft({published, draft}, nextDoc) {
  const baseId = published?._id || draft._id.replace(/^drafts\./, '')
  const draftId = `drafts.${baseId}`
  const body = Object.fromEntries(Object.entries(nextDoc).filter(([k]) => !SYSTEM_FIELDS.includes(k)))
  body._id = draftId
  const tx = client.transaction()
  if (draft) {
    const {_id, _type, ...fields} = body
    tx.patch(draftId, (p) => p.ifRevisionId(draft._rev).set(fields))
  } else {
    tx.create(body)
  }
  await tx.commit({visibility: 'sync'})
  return draftId
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
if (!files.length) {
  console.error('Usage: node scripts/apply-sweep.mjs --check|--apply <sweep.json> [...]')
  process.exit(2)
}
const results = []
const now = new Date().toISOString()

for (const file of files) {
  const sweep = JSON.parse(fs.readFileSync(file, 'utf8'))
  const changes = sweep.changes || []

  // Group by target document so each draft is written once.
  const groups = new Map()
  for (const [i, c] of changes.entries()) {
    const errs = validateChange(c)
    if (errs.length) {
      results.push({file, i, c, status: 'invalid', detail: errs.join('; ')})
      continue
    }
    const target = c.product ? `product:${c.product}` : `article:${c.article}`
    if (!groups.has(target)) groups.set(target, [])
    groups.get(target).push({i, c})
  }

  for (const [target, items] of groups) {
    const [kind, ref] = target.split(/:(.*)/s)
    const pair =
      kind === 'article'
        ? await loadPair(`_type == "article" && slug.current == $ref`, {ref})
        : await loadPair(`_id in [$ref, "drafts." + $ref]`, {ref})

    if (!pair.published && !pair.draft) {
      for (const {i, c} of items) results.push({file, i, c, status: 'missing', detail: `${kind} not found`})
      continue
    }

    // Work on the existing draft if there is one, so pending edits are kept.
    let doc = pair.draft || pair.published
    let changed = false
    let substantive = false

    for (const {i, c} of items) {
      const r =
        c.type === 'article_text'
          ? replaceInDoc(doc, c.field || 'body', c.find, c.replace)
          : c.type === 'table_cell'
            ? replaceTableCell(doc, c)
            : c.type === 'link_add'
              ? addLink(doc, c)
              : c.type === 'block_insert'
                ? insertBlocks(doc, c)
                : c.type === 'product_link'
                  ? replaceProductLink(doc, c)
                  : applyPrice(doc, c)
      results.push({file, i, c, status: r.status, detail: r.detail || ''})
      if (r.status === 'ok') {
        doc = r.doc
        changed = true
        if (c.substantive) substantive = true
      }
    }

    if (changed && kind === 'article' && substantive) doc = {...doc, updatedAt: now}

    if (changed && APPLY) {
      try {
        const id = await writeDraft(pair, doc)
        results.push({file, target, status: 'written', detail: id})
      } catch (e) {
        results.push({file, target, status: 'write-failed', detail: e.message})
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const icon = {ok: 'OK', already: 'ALREADY', written: 'DRAFT', missing: 'NOT FOUND', ambiguous: 'AMBIGUOUS', split: 'SPLIT', invalid: 'INVALID', 'write-failed': 'FAILED'}
const lines = [
  `## Sweep ${APPLY ? 'apply' : 'check'}: ${files.join(', ')}`,
  '',
  APPLY
    ? 'Changes below were written to Sanity **drafts**. Nothing is published: review and publish in Studio.'
    : 'Read-only check against the current Sanity content. Merging this PR writes the OK rows to Sanity drafts.',
  '',
  '| # | Target | Change | Result | Detail |',
  '|---|---|---|---|---|',
]
for (const r of results) {
  if (r.target) {
    lines.push(`| | ${r.target} | | ${icon[r.status]} | ${r.detail} |`)
    continue
  }
  const tgt = r.c.article || r.c.product
  const what =
    r.c.type === 'article_text'
      ? `"${String(r.c.find).slice(0, 60)}" to "${String(r.c.replace).slice(0, 60)}"${r.c.substantive ? ' (substantive)' : ''}`
      : r.c.type === 'table_cell'
        ? `table ${r.c.row} / ${r.c.column}: "${r.c.find}" to "${r.c.replace}"${r.c.substantive ? ' (substantive)' : ''}`
        : r.c.type === 'link_add'
          ? `link "${r.c.anchor}" to ${String(r.c.href).slice(0, 70)}`
          : r.c.type === 'block_insert'
            ? `insert ${r.c.blocks.length} block(s) after "${String(r.c.after).slice(0, 50)}"${r.c.substantive ? ' (substantive)' : ''}`
            : r.c.type === 'product_link'
              ? `link ${String(r.c.findUrl).slice(0, 50)} to ${String(r.c.url).slice(0, 70)}`
              : `price ${r.c.price}`
  lines.push(`| ${r.i + 1} | ${tgt} | ${what.replace(/\|/g, '/')} | ${icon[r.status]} | ${(r.detail || '').replace(/\|/g, '/')} |`)
}
const bad = results.filter((r) => ['missing', 'ambiguous', 'split', 'invalid', 'write-failed'].includes(r.status))
lines.push('', bad.length ? `**${bad.length} item(s) need attention.** Fix the sweep file or edit those by hand.` : 'All items OK.')

const report = lines.join('\n')
console.log(report)
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + '\n')
fs.writeFileSync('sweep-report.md', report + '\n')

// A write failure is a real failure; content mismatches are reported, not fatal.
process.exit(results.some((r) => r.status === 'write-failed') ? 1 : 0)
}

if (isMain) await main()

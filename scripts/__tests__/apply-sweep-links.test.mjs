import {describe, it, expect} from 'vitest'
import {addLink, insertBlocks, validateChange} from '../apply-sweep.mjs'

const doc = {
  body: [
    {_type: 'block', _key: 'a', style: 'normal', markDefs: [], children: [{_type: 'span', _key: 's1', marks: [], text: 'That is the Equinox 2, $6,099 to $6,799. The Equinox 2 again.'}]},
    {_type: 'block', _key: 'b', style: 'normal', markDefs: [], children: [{_type: 'span', _key: 's2', marks: ['strong'], text: 'Bold line here'}]},
    {_type: 'table', rows: [{cells: ['A', 'B']}]},
    {_type: 'block', _key: 'c', style: 'h2', markDefs: [], children: [{_type: 'span', _key: 's3', marks: [], text: 'Next section'}]},
  ],
}
const href = 'https://sunhome.pxf.io/PzxNQN?u=https%3A%2F%2Fsunhomesaunas.com%2Fx'

describe('addLink', () => {
  it('splits the span and links only the anchor', () => {
    const r = addLink(doc, {find: 'That is the Equinox 2, $6,099', anchor: 'Equinox 2', href})
    expect(r.status).toBe('ok')
    const b = r.doc.body[0]
    expect(b.children.map((c) => c.text)).toEqual(['That is the ', 'Equinox 2', ', $6,099 to $6,799. The Equinox 2 again.'])
    expect(b.children.map((c) => c.text).join('')).toBe(doc.body[0].children[0].text)
    expect(b.markDefs).toHaveLength(1)
    expect(b.markDefs[0]).toMatchObject({_type: 'link', href})
    expect(b.children[1].marks).toEqual([b.markDefs[0]._key])
    expect(doc.body[0].children).toHaveLength(1)
  })
  it('is idempotent', () => {
    const once = addLink(doc, {find: 'That is the Equinox 2, $6,099', anchor: 'Equinox 2', href}).doc
    expect(addLink(once, {find: 'That is the Equinox 2, $6,099', anchor: 'Equinox 2', href}).status).toBe('already')
  })
  it('reports ambiguous, missing and formatted text', () => {
    expect(addLink(doc, {find: 'Equinox 2', anchor: 'Equinox 2', href}).status).toBe('ambiguous')
    expect(addLink(doc, {find: 'not there', anchor: 'there', href}).status).toBe('missing')
    expect(addLink(doc, {find: 'Bold line', anchor: 'line', href}).status).toBe('split')
  })
})

describe('insertBlocks', () => {
  const blocks = [
    {style: 'h2', text: 'New heading'},
    {style: 'normal', text: ['See the ', {text: 'Equinox 2', href}, ' for two.']},
  ]
  it('inserts after the matching block with link marks', () => {
    const r = insertBlocks(doc, {after: 'Bold line here', blocks})
    expect(r.status).toBe('ok')
    expect(r.doc.body).toHaveLength(6)
    expect(r.doc.body[2].style).toBe('h2')
    const p = r.doc.body[3]
    expect(p.children.map((c) => c.text).join('')).toBe('See the Equinox 2 for two.')
    expect(p.markDefs[0].href).toBe(href)
    expect(p.children[1].marks).toEqual([p.markDefs[0]._key])
    expect(r.doc.body[4]._type).toBe('table')
    expect(doc.body).toHaveLength(4)
  })
  it('is idempotent and reports a missing or ambiguous anchor', () => {
    const once = insertBlocks(doc, {after: 'Bold line here', blocks}).doc
    expect(insertBlocks(once, {after: 'Bold line here', blocks}).status).toBe('already')
    expect(insertBlocks(doc, {after: 'nowhere', blocks}).status).toBe('missing')
    expect(insertBlocks(doc, {after: 'e', blocks}).status).toBe('ambiguous')
  })
})

describe('validateChange for the new types', () => {
  const base = {source: 'https://x.test', capturedAt: '2026-12-23', reason: 'r', article: 'a'}
  it('accepts valid changes', () => {
    expect(validateChange({...base, type: 'link_add', find: 'the Equinox 2 is', anchor: 'Equinox 2', href})).toEqual([])
    expect(validateChange({...base, type: 'block_insert', after: 'x', blocks: [{style: 'normal', text: 'Hi'}]})).toEqual([])
  })
  it('rejects bad hrefs, em dashes and anchors outside find', () => {
    expect(validateChange({...base, type: 'link_add', find: 'abc', anchor: 'zzz', href}).length).toBe(1)
    expect(validateChange({...base, type: 'link_add', find: 'abc', anchor: 'b', href: 'javascript:alert(1)'}).length).toBe(1)
    expect(validateChange({...base, type: 'block_insert', after: 'x', blocks: [{style: 'normal', text: 'a \u2014 b'}]}).length).toBe(1)
    expect(validateChange({...base, type: 'block_insert', after: 'x', blocks: [{style: 'h1', text: 'a'}]}).length).toBe(1)
  })
})

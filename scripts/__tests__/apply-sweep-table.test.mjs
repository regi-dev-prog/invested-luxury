import {describe, it, expect} from 'vitest'
import {replaceTableCell, validateChange} from '../apply-sweep.mjs'

const doc = {
  body: [
    {_type: 'block', children: [{_type: 'span', text: 'Intro'}]},
    {
      _type: 'table',
      rows: [
        {_type: 'tableRow', cells: ['Brand', 'Resale Retention', 'Entry Point']},
        {_type: 'tableRow', cells: ['Cartier', '85 to 106%', 'About $1,250']},
        {_type: 'tableRow', cells: ['Messika', '50 to 70%', 'About $1,400']},
      ],
    },
  ],
}

describe('replaceTableCell', () => {
  it('replaces the matching cell only', () => {
    const r = replaceTableCell(doc, {row: 'Cartier', column: 'Resale Retention', find: '85 to 106%', replace: '79%'})
    expect(r.status).toBe('ok')
    expect(r.doc.body[1].rows[1].cells).toEqual(['Cartier', '79%', 'About $1,250'])
    expect(doc.body[1].rows[1].cells[1]).toBe('85 to 106%')
  })
  it('reports already when the new value is present', () => {
    const r = replaceTableCell(doc, {row: 'Messika', column: 'Resale Retention', find: 'x', replace: '50 to 70%'})
    expect(r.status).toBe('already')
  })
  it('reports missing when the current cell differs from find', () => {
    const r = replaceTableCell(doc, {row: 'Cartier', column: 'Resale Retention', find: 'wrong', replace: '79%'})
    expect(r.status).toBe('missing')
  })
  it('reports missing for an unknown row or column', () => {
    expect(replaceTableCell(doc, {row: 'Tiffany', column: 'Resale Retention', find: 'a', replace: 'b'}).status).toBe('missing')
    expect(replaceTableCell(doc, {row: 'Cartier', column: 'Nope', find: 'a', replace: 'b'}).status).toBe('missing')
  })
})

describe('replaceTableCell with duplicate first cells', () => {
  const dup = {
    body: [
      {
        _type: 'table',
        rows: [
          {_type: 'tableRow', cells: ['Style', 'Material', 'Price']},
          {_type: 'tableRow', cells: ['Re-Edition 2005', 'Re-Nylon', 'About $1,490']},
          {_type: 'tableRow', cells: ['Re-Edition 2005', 'Saffiano leather', 'About $2,050']},
        ],
      },
    ],
  }
  it('uses find to pick the row', () => {
    const r = replaceTableCell(dup, {row: 'Re-Edition 2005', column: 'Price', find: 'About $2,050', replace: 'About $2,950'})
    expect(r.status).toBe('ok')
    expect(r.doc.body[0].rows[2].cells[2]).toBe('About $2,950')
    expect(r.doc.body[0].rows[1].cells[2]).toBe('About $1,490')
  })
  it('reports already on a re-run', () => {
    const once = replaceTableCell(dup, {row: 'Re-Edition 2005', column: 'Price', find: 'About $1,490', replace: 'About $2,350'}).doc
    expect(replaceTableCell(once, {row: 'Re-Edition 2005', column: 'Price', find: 'About $1,490', replace: 'About $2,350'}).status).toBe('already')
  })
  it('stays ambiguous when find matches neither row', () => {
    expect(replaceTableCell(dup, {row: 'Re-Edition 2005', column: 'Price', find: 'About $9', replace: 'x'}).status).toBe('ambiguous')
  })
})

describe('validateChange table_cell', () => {
  it('accepts a complete change', () => {
    expect(validateChange({type: 'table_cell', article: 'a', row: 'Cartier', column: 'Resale Retention', find: 'x', replace: 'y', source: 'https://x.com', capturedAt: '2026-12-13', reason: 'r'})).toEqual([])
  })
  it('requires row and column', () => {
    expect(validateChange({type: 'table_cell', article: 'a', find: 'x', replace: 'y', source: 'https://x.com', capturedAt: '2026-12-13', reason: 'r'}).length).toBe(2)
  })
})

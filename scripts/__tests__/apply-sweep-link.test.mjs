import {describe, it, expect} from 'vitest'
import {replaceProductLink, validateChange} from '../apply-sweep.mjs'

const doc = {
  affiliateLinks: [
    {_key: 'a', label: 'Fashionphile (Pre-owned)', url: 'https://www.fashionphile.com/'},
    {_key: 'b', label: 'Vestiaire Collective', url: 'https://www.vestiairecollective.com/'},
  ],
}
const NEW = 'https://allu-official.pxf.io/enz4KO?u=x&subId1=chanel-bags-guide'

describe('replaceProductLink', () => {
  it('replaces the matching entry and keeps its _key and the others', () => {
    const r = replaceProductLink(doc, {findUrl: 'https://www.fashionphile.com/', url: NEW, label: 'ALLU (Pre-owned)', retailer: 'other'})
    expect(r.status).toBe('ok')
    expect(r.doc.affiliateLinks[0]).toEqual({_key: 'a', label: 'ALLU (Pre-owned)', url: NEW, retailer: 'other'})
    expect(r.doc.affiliateLinks[1]).toEqual(doc.affiliateLinks[1])
    expect(doc.affiliateLinks[0].url).toBe('https://www.fashionphile.com/')
  })
  it('reports already when the new url is present', () => {
    const applied = replaceProductLink(doc, {findUrl: 'https://www.fashionphile.com/', url: NEW}).doc
    expect(replaceProductLink(applied, {findUrl: 'https://www.fashionphile.com/', url: NEW}).status).toBe('already')
  })
  it('reports missing when no entry has the url', () => {
    expect(replaceProductLink(doc, {findUrl: 'https://nope.com/', url: NEW}).status).toBe('missing')
  })
})

describe('validateChange product_link', () => {
  const base = {type: 'product_link', product: 'p', findUrl: 'https://a.com/', url: NEW, reason: 'r', source: 'https://s.com', capturedAt: '2026-12-23'}
  it('accepts a complete change', () => expect(validateChange(base)).toEqual([]))
  it('rejects a non-https url', () => expect(validateChange({...base, url: 'http://x'})).not.toEqual([]))
})

import { describe, expect, it } from 'vitest';
import { widgetClickEventName } from './analytics';
import { resolveLink } from './affiliateLinks';

const ev = (href: string) =>
  widgetClickEventName(resolveLink(new URL(href), null, 'investedluxury.com'));

describe('widgetClickEventName', () => {
  it('keeps affiliate_link_click for network links', () => {
    expect(
      ev('https://www.anrdoezrs.net/click-101713247-15513564?sid=il-x&url=https%3A%2F%2Fwww.mytheresa.com%2Fus%2Fen%2F'),
    ).toBe('affiliate_link_click');
  });

  it('reports brand sites and unpartnered stores as outbound_click', () => {
    expect(ev('https://www.bottegaveneta.com/')).toBe('outbound_click');
    expect(ev('https://www.net-a-porter.com/en-us/shop/designer/toteme')).toBe('outbound_click');
    expect(ev('https://www.jennikayne.com/products/cashmere')).toBe('outbound_click');
  });

  it('falls back to affiliate_link_click when the href cannot be resolved', () => {
    expect(widgetClickEventName(null)).toBe('affiliate_link_click');
  });
});

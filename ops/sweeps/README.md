# Weekly sweep files

The weekly update sweep (a Claude scheduled task, Mondays) writes one file here per week and opens a PR.

- **On the PR:** `sweep-check.yml` checks every change against live Sanity content (read-only) and comments the result.
- **On merge:** `sweep-apply.yml` writes the changes to Sanity as **drafts**. Nothing is published automatically. Open Studio, review each draft, publish.

Merging the PR is the approval. To drop a single change, delete it from the file on the PR branch before merging.

## Format

```json
{
  "sweep": "2026-11-30",
  "changes": [
    {
      "type": "article_text",
      "article": "the-row-dupes",
      "field": "body",
      "find": "The Row Gala Pant costs $1,090",
      "replace": "The Row Gala Pant costs $1,190",
      "substantive": true,
      "reason": "Price increase on therow.com",
      "source": "https://www.therow.com/products/gala-pant-black-1",
      "capturedAt": "2026-11-30"
    },
    {
      "type": "product_price",
      "product": "product-abc123",
      "price": 1190,
      "reason": "Price increase",
      "source": "https://www.therow.com/products/gala-pant-black-1",
      "capturedAt": "2026-11-30"
    }
  ]
}
```

### Rules the script enforces

- `article_text`: `find` must occur **exactly once** in the field (default `body`; any top-level string such as `excerpt`, or `seo.metaDescription`). If it occurs more than once, make `find` longer. If it crosses bold or link formatting, the change is reported as SPLIT and must be done by hand.
- `substantive: true` sets the article's `updatedAt` to the apply time (feeds dateModified and the sitemap). Use it only for a changed price, verdict or finding, never for typos or links.
- `table_cell`: replaces one cell of a `table` block in the article body. `row` is the row's first cell, `column` is the header text, `find` must equal the cell's current text. If several rows share the same first cell, `find` picks the row. Example: `{"type": "table_cell", "article": "best-jewelry-brands", "row": "Cartier", "column": "Resale Retention", "find": "85 to 106%", "replace": "79%", ...}`.
- `link_add`: makes existing text a link. `find` is a fragment that occurs exactly once, inside one unformatted span; `anchor` is the part of `find` that becomes the link; `href` is an https URL or a site path. Example: `{"type": "link_add", "article": "best-home-sauna-2026", "find": "That is the Equinox 2, $6,099", "anchor": "Equinox 2", "href": "https://...", ...}`. Affiliate links get `rel="sponsored"` and their SubID from the site code, not from here.
- `block_insert`: inserts paragraphs or headings after the block containing `after` (must match exactly one block). `blocks` is a list of `{"style": "normal" | "h2" | "h3", "text": ...}`, where `text` is a string, or a list mixing strings and `{"text": "...", "href": "..."}` link parts.
- `product_link`: replaces one entry of a product's `affiliateLinks`, matched by its current `findUrl`. Sets `url` and, if given, `label`, `retailer`, `retailerName`, `isResale`. The entry keeps its `_key`.
- `product_price`: sets `price` and `priceLastVerified`, and appends to `priceHistory`.
- Every change needs `source` (URL), `capturedAt` (YYYY-MM-DD) and `reason`. No em dashes in `replace`.
- Re-running is safe: changes already present are reported as ALREADY and skipped.

### What the sweep does not put here

Changes that need new reporting, a new verdict, or restructuring go to an IL-Research handoff instead. Those are listed in the weekly report, not in this file.

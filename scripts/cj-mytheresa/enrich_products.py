"""
enrich_products.py — Daily auto-enrichment for InvestedLuxury products.

Runs three passes:

PASS 1 — AFFILIATE WRAPPING
  Find products with raw Mytheresa URLs (not CJ-wrapped).
  Search CJ feed for matching SKU. Wrap with proper CJ tracking link.

PASS 2 — IMAGE AUTO-FETCH
  Find products with at least one valid affiliate link but NO images[].
  Use the imageLink from the CJ result to download a packshot,
  upload to Sanity assets, attach as the product's primary image.
  Never overwrites existing images (Midjourney editorial shots stay).

PASS 5 — ARTICLE BODY LINKS
  Wrap raw Mytheresa (CJ) and Sailo (AWIN) links in article bodies.

PASS 3 — REVALIDATION
  Discover articles affected by mutated products, hit /api/revalidate.

PASS 6 — AUDIT
  Count affiliate links still unwrapped (Mytheresa, Sailo, Villiers without
  id=5TVVOU). Any left after a full --apply run fails the job.

A CJ auth preflight runs before Pass 2 and Pass 4. If CJ_PAT is rejected,
those passes are skipped and the job fails, so GitHub emails the owner.

Exit codes:
  0 = success (even if some entries needed review)
  1 = fatal error (auth, network, or Sanity API failure)

Env vars required:
  SANITY_TOKEN          — Sanity write token (Editor role minimum)
  CJ_PAT                — CJ Personal Access Token
  REVALIDATE_SECRET     — for /api/revalidate (optional, skip if missing)

CLI:
  --dry-run     Preview only. Do not write to Sanity.
  --apply       Apply mutations to Sanity.
  --skip-images Skip Pass 2 (image fetch) — useful when iterating wrapping logic.
  --limit N     Process only first N products in each pass.
"""

import argparse
import json
import re
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

SANITY_PROJECT = "4b3ap7pf"
SANITY_DATASET = "production"
SANITY_API_VERSION = "v2024-01-01"
SANITY_QUERY_URL = (
    f"https://{SANITY_PROJECT}.api.sanity.io/{SANITY_API_VERSION}"
    f"/data/query/{SANITY_DATASET}"
)
SANITY_MUTATE_URL = (
    f"https://{SANITY_PROJECT}.api.sanity.io/{SANITY_API_VERSION}"
    f"/data/mutate/{SANITY_DATASET}"
)
SANITY_ASSET_URL = (
    f"https://{SANITY_PROJECT}.api.sanity.io/{SANITY_API_VERSION}"
    f"/assets/images/{SANITY_DATASET}"
)

PLACEHOLDER_URLS = {
    "https://www.mytheresa.com/",
    "https://mytheresa.com/",
    "https://www.mytheresa.com",
    "https://mytheresa.com",
    "",
}

# CJ wrapping (re-using from existing scripts)
CJ_PUB_ID = "101713247"
CJ_LINK_ID_US = "15513564"
CJ_WRAP_DOMAIN = "anrdoezrs.net"


def log(msg: str) -> None:
    print(f"[enrich] {msg}", flush=True)


# ---------------------------------------------------------------------------
# Sanity I/O
# ---------------------------------------------------------------------------


def sanity_token() -> str:
    t = os.environ.get("SANITY_TOKEN")
    if not t:
        raise RuntimeError("SANITY_TOKEN env var not set")
    return t


def sanity_query(groq: str) -> Any:
    qs = urllib.parse.urlencode({"query": groq})
    req = urllib.request.Request(
        f"{SANITY_QUERY_URL}?{qs}",
        headers={"Authorization": f"Bearer {sanity_token()}"},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())["result"]


def sanity_mutate(mutations: list[dict], dry_run: bool = False) -> dict:
    body = json.dumps({"mutations": mutations}).encode("utf-8")
    url = SANITY_MUTATE_URL
    if dry_run:
        url += "?dryRun=true"
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Authorization": f"Bearer {sanity_token()}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read())


def sanity_upload_image(image_bytes: bytes, content_type: str = "image/jpeg",
                        filename: str = "product.jpg") -> str:
    """Upload bytes to Sanity assets. Returns the asset _id."""
    qs = urllib.parse.urlencode({"filename": filename})
    req = urllib.request.Request(
        f"{SANITY_ASSET_URL}?{qs}",
        data=image_bytes,
        headers={
            "Authorization": f"Bearer {sanity_token()}",
            "Content-Type": content_type,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=120) as r:
        result = json.loads(r.read())
    asset_id = result["document"]["_id"]
    return asset_id


# ---------------------------------------------------------------------------
# CJ wrapping helpers
# ---------------------------------------------------------------------------


def wrap_url(target: str, sid: str, link_id: str = CJ_LINK_ID_US) -> str:
    """Build a CJ deep-link wrap around a target URL with a tracking SID."""
    encoded = urllib.parse.quote(target, safe="")
    return (
        f"https://www.{CJ_WRAP_DOMAIN}/click-{CJ_PUB_ID}-{link_id}"
        f"?sid={sid}&url={encoded}"
    )


def is_wrapped(url: str) -> bool:
    """True if URL is already a CJ tracking link."""
    if not url:
        return False
    return CJ_WRAP_DOMAIN in url or "click-" in url


def is_placeholder(url: str | None) -> bool:
    """True if URL is empty or points to a retailer homepage."""
    if not url:
        return True
    return url.strip() in PLACEHOLDER_URLS


def derive_sid(doc_id: str, slug: str | None = None) -> str:
    """Build a CJ SID from product doc_id or slug. Format: il-<slug>"""
    base = slug or doc_id.replace("product-", "")
    base = base.lower().replace("_", "-").replace(" ", "-")
    if not base.startswith("il-"):
        base = f"il-{base}"
    return base


# ---------------------------------------------------------------------------
# Image download
# ---------------------------------------------------------------------------


def download_image(url: str, max_bytes: int = 5 * 1024 * 1024) -> tuple[bytes, str]:
    """Download an image from a URL. Returns (bytes, content_type)."""
    req = urllib.request.Request(
        url,
        headers={
            # Mimic a browser — Mytheresa CDN sometimes blocks generic UAs
            "User-Agent": (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/120.0.0.0 Safari/537.36"
            ),
            "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        data = r.read(max_bytes)
        if len(data) >= max_bytes:
            raise ValueError(f"Image > {max_bytes} bytes, refusing to download")
        ct = r.headers.get("Content-Type", "image/jpeg").split(";")[0].strip()
    return data, ct


# ---------------------------------------------------------------------------
# Pass 1 — Affiliate wrapping
# ---------------------------------------------------------------------------


PRODUCTS_NEEDING_WRAP_GROQ = """
*[_type == "product"
  && count(affiliateLinks[
      defined(url)
      && url != ""
      && (url match "*mytheresa.com*")
      && !(url match "*anrdoezrs.net*")
      && !(url match "*tkqlhce.com*")
      && !(url match "*dpbolvw.net*")
      && !(url match "*jdoqocy.com*")
      && !(url match "*kqzyfj.com*")
  ]) > 0
] {
  _id,
  name,
  "slug": slug.current,
  "brand": brand->name,
  affiliateLinks[]{
    _key,
    url,
    retailer,
    isPrimary
  }
}
"""


def find_products_needing_wrap() -> list[dict]:
    """Find products that have at least one raw Mytheresa URL (not CJ-wrapped)."""
    return sanity_query(PRODUCTS_NEEDING_WRAP_GROQ) or []


def build_wrap_mutations(products: list[dict], limit: int | None = None) -> tuple[list[dict], list[dict]]:
    """Build mutation patches to wrap raw URLs in-place.
    Returns (mutations, plan) where plan has human-readable diffs."""
    mutations = []
    plan = []
    n = 0
    for p in products:
        if limit and n >= limit:
            break
        sid = derive_sid(p["_id"], p.get("slug"))
        for link in p.get("affiliateLinks") or []:
            url = link.get("url") or ""
            if not url or is_wrapped(url) or "mytheresa.com" not in url:
                continue
            if is_placeholder(url):
                # Don't wrap placeholders in pass 1; pass 1 only fixes raw real URLs
                continue
            new_url = wrap_url(url, sid)
            location = f'affiliateLinks[_key=="{link["_key"]}"].url'
            mutations.append({
                "patch": {
                    "query": f'*[_id == "{p["_id"]}" || _id == "drafts.{p["_id"]}"]',
                    "set": {location: new_url},
                }
            })
            plan.append({
                "doc_id": p["_id"],
                "doc_name": p.get("name") or p["_id"],
                "location": location,
                "old_url": url,
                "new_url": new_url,
                "kind": "wrap",
            })
            n += 1
            if limit and n >= limit:
                break
    return mutations, plan


# ---------------------------------------------------------------------------
# Pass 2 — Image auto-fetch
# ---------------------------------------------------------------------------


PRODUCTS_NEEDING_IMAGE_GROQ = """
*[_type == "product"
  && !defined(images[0])
  && count(affiliateLinks[
      defined(url)
      && url != ""
      && url != "https://www.mytheresa.com/"
      && url != "https://mytheresa.com/"
  ]) > 0
] {
  _id,
  name,
  "slug": slug.current,
  "brand": brand->name,
  affiliateLinks[]{
    _key,
    url,
    isPrimary
  }
}
"""


def find_products_needing_image() -> list[dict]:
    return sanity_query(PRODUCTS_NEEDING_IMAGE_GROQ) or []


MYTHERESA_SKU_RE = re.compile(r"-(p\d{8})(?:[/?#]|$)", re.I)


def mytheresa_sku(product: dict) -> str | None:
    """Return the Mytheresa SKU (e.g. 'p01210375') if any affiliate link
    targets a Mytheresa product page. Handles CJ-wrapped links (?url=...)."""
    for link in product.get("affiliateLinks") or []:
        url = link.get("url") or ""
        try:
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
            target = (qs.get("url") or [url])[0]
        except Exception:
            target = url
        m = MYTHERESA_SKU_RE.search(urllib.parse.unquote(target))
        if m:
            return m.group(1).lower()
    return None


def fetch_image_from_cj(brand: str, name: str, sku: str | None = None) -> str | None:
    """Search CJ for a product matching brand + name, return imageLink (or None).

    Tries multiple keyword variations because Sanity product names sometimes
    already include the brand (e.g. name='The Row Margaux 15' brand='The Row'),
    which causes duplicate-brand keywords like 'The Row The Row Margaux 15'
    that confuse CJ's search.
    """
    from cj_search import search_product, best_match

    brand = (brand or "").strip()
    name = (name or "").strip()
    if not brand and not name:
        return None

    # Build keyword variations to try in order
    keywords = []
    name_lower = name.lower()
    brand_lower = brand.lower()
    if brand_lower and name_lower.startswith(brand_lower):
        # name already includes brand → don't duplicate
        keywords.append(name)
        # Also try without brand prefix if name has more words
        rest = name[len(brand):].strip()
        if rest and rest != name:
            keywords.append(f"{brand} {rest}")  # normalized form
    else:
        keywords.append(f"{brand} {name}".strip())
        if name:
            keywords.append(name)  # fallback: just the name
        if brand:
            keywords.append(brand)  # last resort: brand only (rare match)

    # Deduplicate while preserving order
    seen = set()
    unique_keywords = []
    for k in keywords:
        kn = k.lower().strip()
        if kn and kn not in seen:
            seen.add(kn)
            unique_keywords.append(k)

    # When the Sanity link already points at an exact Mytheresa product page,
    # an exact SKU hit in the CJ results is authoritative: no fuzzy matching.
    if sku:
        unique_keywords.append(sku)

    for kw in unique_keywords:
        try:
            results = search_product(kw, advertiser="us", limit=20)
        except Exception as e:
            log(f"    CJ search failed for '{kw}': {e}")
            continue
        if not results:
            continue
        if sku:
            exact = [r for r in results
                     if sku in (r.get("link") or "").lower() and r.get("imageLink")]
            if exact:
                return exact[0]["imageLink"]
        best, _ = best_match(results, brand=brand, name=name)
        if best and best.get("imageLink"):
            return best["imageLink"]

    return None


def attach_image_to_product(doc_id: str, asset_id: str, dry_run: bool = False) -> bool:
    """Attach an existing Sanity image asset as the product's primary image."""
    import secrets
    new_image_block = {
        "_type": "image",
        "_key": secrets.token_hex(6),
        "asset": {"_type": "reference", "_ref": asset_id},
    }
    mutation = {
        "patch": {
            "query": f'*[_id == "{doc_id}" || _id == "drafts.{doc_id}"]',
            "setIfMissing": {"images": []},
            "insert": {
                "after": "images[-1]",
                "items": [new_image_block],
            },
        }
    }
    sanity_mutate([mutation], dry_run=dry_run)
    return True


def run_image_pass(products: list[dict], dry_run: bool, limit: int | None) -> dict:
    """Try to fetch images for products that need them. Returns stats."""
    stats = {"checked": 0, "fetched": 0, "uploaded": 0, "attached": 0,
             "no_match": 0, "download_failed": 0, "upload_failed": 0,
             "attach_failed": 0}
    for i, p in enumerate(products):
        if limit and i >= limit:
            break
        stats["checked"] += 1
        brand = p.get("brand") or ""
        name = p.get("name") or ""
        log(f"  [{i+1}/{len(products)}] {p['_id']}: {brand} {name}")

        # 1. Find imageLink in CJ feed
        sku = mytheresa_sku(p)
        image_url = fetch_image_from_cj(brand, name, sku=sku)
        if not image_url:
            log(f"      ✗ no CJ match (no_match)")
            stats["no_match"] += 1
            continue
        stats["fetched"] += 1
        log(f"      ✓ found imageLink: {image_url[:80]}")

        if dry_run:
            continue

        # 2. Download
        try:
            data, ctype = download_image(image_url)
            log(f"      ✓ downloaded {len(data)} bytes ({ctype})")
        except Exception as e:
            log(f"      ✗ download failed: {e}")
            stats["download_failed"] += 1
            continue

        # 3. Upload to Sanity
        try:
            ext = ctype.split("/")[-1].split(";")[0].strip() or "jpg"
            slug = (p.get("slug") or p["_id"]).replace("product-", "")
            filename = f"{slug}-cj.{ext}"
            asset_id = sanity_upload_image(data, content_type=ctype, filename=filename)
            log(f"      ✓ uploaded asset {asset_id}")
            stats["uploaded"] += 1
        except Exception as e:
            log(f"      ✗ upload failed: {e}")
            stats["upload_failed"] += 1
            continue

        # 4. Attach to product
        try:
            attach_image_to_product(p["_id"], asset_id, dry_run=False)
            log(f"      ✓ attached to {p['_id']}")
            stats["attached"] += 1
        except Exception as e:
            log(f"      ✗ attach failed: {e}")
            stats["attach_failed"] += 1
            continue

        time.sleep(0.7)  # be polite to Mytheresa CDN
    return stats


# ---------------------------------------------------------------------------
# Pass 4 — Mytheresa affiliate opportunity discovery
# ---------------------------------------------------------------------------

# Find all products that do NOT already have a Mytheresa affiliate link.
# Includes products with non-affiliate links (Saint Laurent.com, Khaite.com, etc.)
# whose author would benefit from adding a Mytheresa option.
PRODUCTS_NEEDING_MYTHERESA_OPPORTUNITY_GROQ = """
*[_type == "product"
  && count(affiliateLinks[
      defined(url)
      && url != ""
      && (lower(retailer) match "*mytheresa*" || url match "*mytheresa*")
  ]) == 0
] {
  _id,
  name,
  "slug": slug.current,
  "brand": brand->name,
  affiliateLinks[]{
    _key,
    url,
    retailer,
    retailerName,
    isPrimary
  }
}
"""


def find_mytheresa_opportunities() -> list[dict]:
    return sanity_query(PRODUCTS_NEEDING_MYTHERESA_OPPORTUNITY_GROQ) or []


def find_mytheresa_match_for_opportunity(brand: str, name: str) -> dict | None:
    """Search CJ for the product. Returns full match dict (link, image, title) or None.

    Pass 4 uses STRICTER matching than Pass 2 image fetch because the consequence
    of a wrong match here is that we send a reader to a different product (e.g.
    'Golden Goose Superstar' → 'Golden Goose Lightstar') which is misleading and
    damages credibility. Image fetch is more forgiving — a generic packshot of
    the same brand is acceptable as a fallback.

    Strict requirements (in addition to best_match's existing filters):
    - Token overlap ≥ 70% of meaningful name tokens
    - Model identifier (distinctive multi-letter token) must match if present
    """
    from cj_search import search_product, best_match

    brand = (brand or "").strip()
    name = (name or "").strip()
    if not brand and not name:
        return None

    # Same keyword strategy as fetch_image_from_cj
    keywords = []
    name_lower = name.lower()
    brand_lower = brand.lower()
    if brand_lower and name_lower.startswith(brand_lower):
        keywords.append(name)
        rest = name[len(brand):].strip()
        if rest and rest != name:
            keywords.append(f"{brand} {rest}")
    else:
        keywords.append(f"{brand} {name}".strip())
        if name:
            keywords.append(name)

    seen = set()
    unique_keywords = []
    for k in keywords:
        kn = k.lower().strip()
        if kn and kn not in seen:
            seen.add(kn)
            unique_keywords.append(k)

    # Tokenize the source name for strict overlap checking
    import re
    STOPWORDS = {
        "the", "a", "an", "and", "or", "of", "in", "with", "for",
        # Common fashion descriptors that don't identify a product
        "leather", "suede", "calfskin", "shearling", "cashmere", "wool", "silk",
        "cotton", "linen", "denim", "satin", "velvet", "knit", "knitted",
        "blend", "virgin", "merino",
        "small", "medium", "large", "mini", "micro", "maxi",
        "high", "low", "mid", "rise", "waist", "leg", "wide", "slim", "straight",
        "long", "short", "ankle", "knee",
        "black", "white", "brown", "beige", "navy", "blue", "red", "green",
        "grey", "gray", "tan", "cream", "ivory", "camel", "burgundy",
        "shoes", "boots", "boot", "sneakers", "sneaker", "loafer", "loafers",
        "sandal", "sandals", "flats", "flat", "pumps", "heel", "heels",
        "bag", "bags", "tote", "clutch", "wallet", "belt", "scarf", "sweater",
        "jeans", "pants", "trousers", "shirt", "blouse", "skirt", "dress",
        "coat", "jacket", "pant", "pouch", "handbag",
    }

    def meaningful_tokens(s: str) -> set[str]:
        # Lowercase, split on non-alphanumeric, drop short tokens and stopwords
        toks = re.findall(r"[a-z0-9]+", s.lower())
        return {t for t in toks if len(t) >= 3 and t not in STOPWORDS}

    def url_slug(link: str) -> str:
        # Get the descriptive slug between /us/en/women/ and -pXXXXXXXX
        m = re.search(r"/us/en/women/(.+?)-p\d+", link)
        if m:
            return m.group(1)
        return link.split("/")[-1]

    src_tokens = meaningful_tokens(f"{brand} {name}")

    for kw in unique_keywords:
        try:
            results = search_product(kw, advertiser="us", limit=20)
        except Exception:
            continue
        if not results:
            continue
        best, _ = best_match(results, brand=brand, name=name)
        if not best:
            continue

        link = best.get("link", "")
        if not link:
            continue

        # Must be Format A
        if "/us/en/women/" not in link:
            continue

        # Strict token overlap check
        # We check ONLY the URL slug, not the CJ title — Mytheresa product
        # URLs are canonical product identifiers (e.g. khaite-billy-leather-...).
        # CJ titles can be promotional and may include unrelated tokens that
        # accidentally match (e.g. a Fendi sunglasses title might contain
        # 'baguette' as a marketing reference).
        #
        # The key requirement: a token in the SOURCE name that is NOT a brand
        # token must appear in the URL slug. This catches:
        #   "Golden Goose Superstar" → "Golden Goose Lightstar" (superstar absent)
        #   "The Row Sam" → "The Row Canvas" (sam absent)
        #   "Khaite Pippen" → "Khaite Billy" (pippen absent)
        #   "Fendi Baguette" → "Fendi Oval Sunglasses" (baguette absent)
        # While still accepting:
        #   "Khaite Danielle Jeans" → "Khaite Danielle High-Rise Jeans"
        #   "Toteme T-Lock Bag" → "Toteme T-Lock Suede Shoulder Bag"

        slug = url_slug(link)
        slug_tokens = meaningful_tokens(slug)
        brand_tokens = meaningful_tokens(brand)

        # If brand was empty/short, the first significant token of `name` is
        # likely the brand. Treat the first src token as part of brand_tokens
        # to avoid the case where 'Khaite Pippen Loafer' with empty brand
        # treats {khaite, pippen} as model tokens and matches on {khaite}.
        if not brand_tokens and src_tokens:
            # Use ordered tokenization to find the first meaningful token
            ordered = [
                t for t in re.findall(r"[a-z0-9]+", name.lower())
                if len(t) >= 3 and t not in STOPWORDS
            ]
            if ordered:
                brand_tokens = {ordered[0]}

        # Tokens in source that are NOT part of the brand — these are the
        # distinguishing model/style identifiers
        model_tokens = src_tokens - brand_tokens

        if not model_tokens:
            # Source has only brand tokens (e.g. "Khaite" alone with no model
            # name in the product). Cannot verify match — too risky.
            continue

        # Require AT LEAST ONE model token to appear in the URL slug.
        # This is the core check: if we can't verify the specific model name
        # in the canonical URL, we can't claim this is the same product.
        if not (model_tokens & slug_tokens):
            continue

        return best

    return None


def run_opportunity_pass(products: list[dict], dry_run: bool, limit: int | None) -> dict:
    """For each product without a Mytheresa link, try to find a Mytheresa
    equivalent in CJ feed and add it as a new primary affiliate link."""
    import secrets

    stats = {
        "checked": 0,
        "found_match": 0,
        "added_link": 0,
        "no_match": 0,
        "mutate_failed": 0,
    }

    mutated_doc_ids: set[str] = set()

    for i, p in enumerate(products):
        if limit and i >= limit:
            break
        stats["checked"] += 1
        brand = p.get("brand") or ""
        name = p.get("name") or ""
        log(f"  [{i+1}/{len(products)}] {p['_id']}: {brand} {name}")

        match = find_mytheresa_match_for_opportunity(brand, name)
        if not match:
            log(f"      ✗ no Mytheresa match in CJ feed")
            stats["no_match"] += 1
            continue
        stats["found_match"] += 1

        # Clean the URL (strip query params from CJ feed)
        target = match["link"].split("?")[0]
        sid = derive_sid(p["_id"], p.get("slug"))
        wrapped = wrap_url(target, sid)
        log(f"      ✓ found: {target}")
        log(f"        → {wrapped[:90]}…")

        if dry_run:
            continue

        # Build a multi-step patch:
        #   1. Set isPrimary=false on every existing affiliateLink that has it
        #   2. Append a new Mytheresa affiliateLink with isPrimary=true
        new_link = {
            "_type": "affiliateLink",
            "_key": secrets.token_hex(6),
            "url": wrapped,
            "retailer": "Mytheresa",
            "retailerName": "Mytheresa",
            "isAffiliate": True,
            "isPrimary": True,
            "inStock": True,
        }

        # First mutation: demote existing primaries
        demote_patches = []
        for existing in p.get("affiliateLinks") or []:
            if existing.get("isPrimary"):
                key = existing["_key"]
                demote_patches.append({
                    "patch": {
                        "query": f'*[_id == "{p["_id"]}" || _id == "drafts.{p["_id"]}"]',
                        "set": {f'affiliateLinks[_key=="{key}"].isPrimary': False},
                    }
                })

        # Second mutation: append new Mytheresa link
        append_patch = {
            "patch": {
                "query": f'*[_id == "{p["_id"]}" || _id == "drafts.{p["_id"]}"]',
                "setIfMissing": {"affiliateLinks": []},
                "insert": {
                    "after": "affiliateLinks[-1]",
                    "items": [new_link],
                },
            }
        }

        try:
            sanity_mutate(demote_patches + [append_patch], dry_run=False)
            log(f"      ✓ added Mytheresa link as primary")
            stats["added_link"] += 1
            mutated_doc_ids.add(p["_id"])
        except Exception as e:
            log(f"      ✗ mutate failed: {e}")
            stats["mutate_failed"] += 1
            continue

        time.sleep(0.5)  # rate-limit CJ + Sanity

    stats["mutated_doc_ids"] = list(mutated_doc_ids)
    return stats


# ---------------------------------------------------------------------------
# CJ auth preflight
# ---------------------------------------------------------------------------


def cj_preflight() -> str | None:
    """Make one cheap CJ call. Returns an error string if CJ_PAT is missing or
    rejected (HTTP 401/403), else None.

    Without this, an expired CJ_PAT makes every lookup in Pass 2 and Pass 4
    log "no CJ match" and the run still exits 0. That is what happened from
    2026-11-10: a month of green runs with no images and no new links.
    """
    from cj_search import search_product
    try:
        search_product("Prada", advertiser="us", limit=1)
    except Exception as e:
        msg = str(e)
        if "CJ_PAT" in msg or "HTTP 401" in msg or "HTTP 403" in msg:
            return msg
        log(f"  (CJ preflight non-auth error, continuing: {msg[:200]})")
    return None


# ---------------------------------------------------------------------------
# Pass 5 — Article body link wrapping (Mytheresa via CJ, Sailo via AWIN)
# ---------------------------------------------------------------------------

AWIN_SAILO_MID = "92667"
AWIN_AFF_ID = "2829242"
CJ_DOMAINS = ("anrdoezrs.net", "tkqlhce.com", "dpbolvw.net", "jdoqocy.com", "kqzyfj.com")
VILLIERS_ID = "5TVVOU"


def _host(url: str) -> str:
    try:
        return urllib.parse.urlparse(url).netloc.lower()
    except Exception:
        return ""


def classify_affiliate_url(url: str | None) -> str | None:
    """'mytheresa-raw' | 'sailo-raw' | 'villiers-raw' | None (wrapped or not affiliate)."""
    if not url:
        return None
    h = _host(url)
    if h.endswith("mytheresa.com") and not is_placeholder(url):
        return "mytheresa-raw"
    if h.endswith("sailo.com"):
        return "sailo-raw"
    if h.endswith("villiers.ai") and f"id={VILLIERS_ID}" not in url:
        return "villiers-raw"
    return None


def wrap_sailo(target: str, slug: str, clickref2: str) -> str:
    return (
        "https://www.awin1.com/cread.php"
        f"?awinmid={AWIN_SAILO_MID}&awinaffid={AWIN_AFF_ID}"
        f"&clickref={slug}&clickref2={clickref2}&clickref3=site"
        f"&ued={urllib.parse.quote(target, safe='')}"
    )


def _sailo_clickref2(url: str, block_index: int, block_text: str) -> str:
    if block_text.strip().lower().startswith("sources"):
        return "sources-list"
    if "/boats/" in url:
        return f"body-p{block_index}-listing"
    if "/boat-rentals/" in url:
        return f"body-p{block_index}-city"
    return f"body-p{block_index}-page"


ARTICLES_WITH_RAW_BODY_LINKS_GROQ = """
*[_type == "article"
  && count(body[].markDefs[
      defined(href) && (
        (href match "*mytheresa.com*"
          && !(href match "*anrdoezrs.net*") && !(href match "*tkqlhce.com*")
          && !(href match "*dpbolvw.net*") && !(href match "*jdoqocy.com*")
          && !(href match "*kqzyfj.com*"))
        || (href match "*sailo.com*" && !(href match "*awin1.com*"))
      )
  ]) > 0
] { _id, _rev, "slug": slug.current, body }
"""


def run_body_link_pass(dry_run: bool) -> dict:
    """Wrap raw Mytheresa and Sailo links inside article bodies (published
    docs and drafts). Text is never touched, only markDefs[].href."""
    articles = sanity_query(ARTICLES_WITH_RAW_BODY_LINKS_GROQ) or []
    stats = {"articles": 0, "links": 0, "article_ids": []}
    mutations = []
    for a in articles:
        slug = a.get("slug") or a["_id"].replace("drafts.", "").replace("article-", "")
        changed = 0
        for i, block in enumerate(a.get("body") or [], 1):
            text = "".join(c.get("text", "") for c in block.get("children", []) or [])
            for md in block.get("markDefs", []) or []:
                href = md.get("href") or ""
                kind = classify_affiliate_url(href)
                if kind == "mytheresa-raw":
                    md["href"] = wrap_url(href, f"il-{slug}")
                elif kind == "sailo-raw":
                    md["href"] = wrap_sailo(href, slug, _sailo_clickref2(href, i, text))
                else:
                    continue
                changed += 1
                log(f"  {a['_id']} p{i}: {href[:80]} → wrapped")
        if changed:
            stats["articles"] += 1
            stats["links"] += changed
            stats["article_ids"].append(a["_id"].replace("drafts.", ""))
            mutations.append({"patch": {"id": a["_id"], "ifRevisionID": a["_rev"],
                                        "set": {"body": a["body"]}}})
    if mutations:
        log(f"Calling Sanity for {len(mutations)} articles (dryRun={dry_run})…")
        sanity_mutate(mutations, dry_run=dry_run)
    return stats


def article_paths_for_ids(article_ids: set[str]) -> list[str]:
    if not article_ids:
        return []
    ids_str = ",".join(f'"{x}"' for x in sorted(article_ids))
    groq = (
        f'*[_id in [{ids_str}] && defined(slug.current)]{{'
        '"slug": slug.current, '
        '"categorySlug": coalesce(categories[0]->slug.current, ""), '
        '"parentSlug": coalesce(categories[0]->parentCategory->slug.current, "")'
        '}'
    )
    out = set()
    for a in sanity_query(groq) or []:
        if a.get("parentSlug") and a.get("categorySlug") and a.get("slug"):
            out.add(f"/{a['parentSlug']}/{a['categorySlug']}/{a['slug']}")
    return sorted(out)


# ---------------------------------------------------------------------------
# Pass 6 — Audit (fails the run if anything is left unwrapped)
# ---------------------------------------------------------------------------


def run_audit() -> dict:
    docs = sanity_query(
        '*[_type in ["article", "product"]]{_id, _type, '
        '"hrefs": body[].markDefs[].href, "urls": affiliateLinks[].url, '
        '"hasImage": defined(images[0])}'
    ) or []
    raw: dict[str, list[str]] = {}
    mytheresa_products_without_image = 0
    for d in docs:
        links = (d.get("hrefs") or []) + (d.get("urls") or [])
        for u in links:
            kind = classify_affiliate_url(u)
            if kind:
                raw.setdefault(kind, []).append(f"{d['_id']}: {u[:120]}")
        if (d["_type"] == "product" and not d.get("hasImage")
                and any("mytheresa" in (u or "") for u in (d.get("urls") or []))):
            mytheresa_products_without_image += 1
    return {
        "raw_links": {k: len(v) for k, v in raw.items()},
        "raw_examples": {k: v[:10] for k, v in raw.items()},
        "mytheresa_products_without_image": mytheresa_products_without_image,
    }


def write_step_summary(summary: dict, audit: dict | None) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    lines = ["## Enrich products", ""]
    if summary["errors"]:
        lines += ["### ❌ Errors", ""] + [f"- {e[:300]}" for e in summary["errors"]] + [""]
    if audit:
        lines += ["### Audit", "",
                  f"- Unwrapped affiliate links: {sum(audit['raw_links'].values())} {audit['raw_links']}",
                  f"- Mytheresa products without image: {audit['mytheresa_products_without_image']}",
                  ""]
        for kind, ex in audit["raw_examples"].items():
            lines += [f"**{kind}**", ""] + [f"- `{e}`" for e in ex] + [""]
    lines += ["<details><summary>Full summary</summary>", "", "```json",
              json.dumps(summary, indent=2, default=str)[:20000], "```", "</details>"]
    with open(path, "a") as f:
        f.write("\n".join(lines) + "\n")


# ---------------------------------------------------------------------------
# Pass 3 — Revalidation
# ---------------------------------------------------------------------------


def find_affected_article_paths(product_doc_ids: set[str]) -> list[str]:
    if not product_doc_ids:
        return []
    ids_str = ",".join(f'"{x}"' for x in sorted(product_doc_ids))
    # Use string concat instead of .format() — GROQ uses {} for projections
    # which conflicts with str.format() placeholder syntax.
    groq = (
        '*[_type == "article" && defined(slug.current) && ('
        f'primaryProduct._ref in [{ids_str}] || '
        f'count(secondaryProducts[_ref in [{ids_str}]]) > 0 || '
        f'count(body[].markDefs[reference._ref in [{ids_str}]]) > 0'
        ')] {'
        '"slug": slug.current, '
        '"categorySlug": coalesce(categories[0]->slug.current, ""), '
        '"parentSlug": coalesce(categories[0]->parentCategory->slug.current, "")'
        '}'
    )
    try:
        articles = sanity_query(groq)
    except Exception as e:
        log(f"  ✗ article discovery failed: {e}")
        return []
    paths = set()
    for a in articles or []:
        parent = a.get("parentSlug") or ""
        cat = a.get("categorySlug") or ""
        slug = a.get("slug") or ""
        if parent and cat and slug:
            paths.add(f"/{parent}/{cat}/{slug}")
    return sorted(paths)


def revalidate_paths(paths: list[str], secret: str) -> None:
    for p in paths:
        try:
            qs = urllib.parse.urlencode({"secret": secret, "path": p})
            url = f"https://investedluxury.com/api/revalidate?{qs}"
            with urllib.request.urlopen(url, timeout=30) as r:
                resp = json.loads(r.read())
            ok = "✓" if resp.get("ok") else "✗"
            log(f"  {ok} {p}")
        except Exception as e:
            log(f"  ✗ {p}  →  {type(e).__name__}: {e}")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true",
                        help="Preview only. No writes to Sanity.")
    parser.add_argument("--apply", action="store_true",
                        help="Apply mutations to Sanity.")
    parser.add_argument("--skip-images", action="store_true",
                        help="Skip Pass 2 (image fetch).")
    parser.add_argument("--skip-opportunity", action="store_true",
                        help="Skip Pass 4 (Mytheresa affiliate opportunity discovery).")
    parser.add_argument("--limit", type=int, default=None,
                        help="Limit each pass to N products.")
    args = parser.parse_args()

    if not args.dry_run and not args.apply:
        log("ERROR: pass --dry-run or --apply")
        return 1

    summary = {
        "wrap": {"raw_products": 0, "mutations": 0},
        "image": {},
        "opportunity": {},
        "revalidate": {"paths": 0},
        "errors": [],
    }
    mutated_doc_ids: set[str] = set()

    # ============================================================
    # PASS 1 — Affiliate wrapping
    # ============================================================
    log("=" * 70)
    log("PASS 1 — Affiliate wrapping")
    log("=" * 70)
    try:
        raw_products = find_products_needing_wrap()
        summary["wrap"]["raw_products"] = len(raw_products)
        log(f"Found {len(raw_products)} products with raw Mytheresa URLs")

        mutations, plan = build_wrap_mutations(raw_products, limit=args.limit)
        summary["wrap"]["mutations"] = len(mutations)
        log(f"Built {len(mutations)} wrap mutations")

        for entry in plan[:20]:
            log(f"  {entry['doc_id']}: {entry['old_url'][:80]} → wrapped")

        if mutations:
            log(f"Calling Sanity (dryRun={args.dry_run})…")
            sanity_mutate(mutations, dry_run=args.dry_run)
            log(f"  ✓ {len(mutations)} mutations applied")
            for entry in plan:
                mutated_doc_ids.add(entry["doc_id"])
    except Exception as e:
        log(f"  ✗ Pass 1 failed: {e}")
        summary["errors"].append(f"pass1: {e}")

    # ============================================================
    # PASS 5 — Article body links (Mytheresa → CJ, Sailo → AWIN)
    # ============================================================
    log("")
    log("=" * 70)
    log("PASS 5 — Article body link wrapping")
    log("=" * 70)
    body_article_ids: set[str] = set()
    try:
        bstats = run_body_link_pass(args.dry_run)
        body_article_ids = set(bstats.pop("article_ids"))
        summary["body_links"] = bstats
        log(f"  Body link pass stats: {bstats}")
    except Exception as e:
        log(f"  ✗ Pass 5 failed: {e}")
        summary["errors"].append(f"pass5: {e}")

    # ============================================================
    # CJ auth preflight — Pass 2 and Pass 4 both depend on CJ_PAT
    # ============================================================
    cj_error = cj_preflight()
    if cj_error:
        log("")
        log(f"✗ CJ auth failed: {cj_error[:200]}")
        log("  Renew CJ_PAT at developers.cj.com and update the repo secret.")
        log("  Skipping Pass 2 and Pass 4.")
        summary["errors"].append(f"cj_auth: {cj_error[:200]}")
        args.skip_images = True
        args.skip_opportunity = True

    # ============================================================
    # PASS 2 — Image auto-fetch
    # ============================================================
    if args.skip_images:
        log("")
        log("PASS 2 — SKIPPED (--skip-images)")
    else:
        log("")
        log("=" * 70)
        log("PASS 2 — Image auto-fetch")
        log("=" * 70)
        try:
            need_image = find_products_needing_image()
            log(f"Found {len(need_image)} products without images that have valid affiliate links")
            stats = run_image_pass(need_image, args.dry_run, args.limit)
            summary["image"] = stats
            log(f"  Image pass stats: {stats}")
            # No need to add to mutated_doc_ids — image attach already triggers
            # Sanity update event, and articles using the product will rebuild
            # via the wrap pass discovery (or the next ISR cycle).
        except Exception as e:
            log(f"  ✗ Pass 2 failed: {e}")
            summary["errors"].append(f"pass2: {e}")

    # ============================================================
    # PASS 4 — Mytheresa affiliate opportunity discovery
    # ============================================================
    if args.skip_opportunity:
        log("")
        log("PASS 4 — SKIPPED (--skip-opportunity)")
    else:
        log("")
        log("=" * 70)
        log("PASS 4 — Mytheresa affiliate opportunity discovery")
        log("=" * 70)
        try:
            opportunities = find_mytheresa_opportunities()
            log(f"Found {len(opportunities)} products without Mytheresa affiliate link")
            stats = run_opportunity_pass(opportunities, args.dry_run, args.limit)
            for did in stats.pop("mutated_doc_ids", []):
                mutated_doc_ids.add(did)
            summary["opportunity"] = stats
            log(f"  Opportunity pass stats: {stats}")
        except Exception as e:
            log(f"  ✗ Pass 4 failed: {e}")
            summary["errors"].append(f"pass4: {e}")

    # ============================================================
    # PASS 3 — Revalidate affected articles
    # ============================================================
    log("")
    log("=" * 70)
    log("PASS 3 — Revalidate affected article paths")
    log("=" * 70)
    secret = os.environ.get("REVALIDATE_SECRET")
    if args.dry_run:
        log("  (skipping revalidate in --dry-run mode)")
    elif not secret:
        log("  (REVALIDATE_SECRET not set — skipping revalidate)")
    elif not mutated_doc_ids and not body_article_ids:
        log("  (nothing mutated — nothing to revalidate)")
    else:
        log(f"Discovering articles using {len(mutated_doc_ids)} mutated products…")
        paths = sorted(set(find_affected_article_paths(mutated_doc_ids))
                       | set(article_paths_for_ids(body_article_ids)))
        summary["revalidate"]["paths"] = len(paths)
        log(f"Found {len(paths)} affected article paths")
        if paths:
            time.sleep(2)  # let Sanity propagate
            revalidate_paths(paths, secret)

    # ============================================================
    # Summary
    # ============================================================
    # ============================================================
    # PASS 6 — Audit
    # ============================================================
    log("")
    log("=" * 70)
    log("PASS 6 — Audit")
    log("=" * 70)
    audit = None
    try:
        if not args.dry_run:
            time.sleep(3)  # let writes settle before re-reading
        audit = run_audit()
        summary["audit"] = {k: v for k, v in audit.items() if k != "raw_examples"}
        total_raw = sum(audit["raw_links"].values())
        log(f"  Unwrapped affiliate links: {total_raw} {audit['raw_links']}")
        log(f"  Mytheresa products without image: {audit['mytheresa_products_without_image']}")
        for kind, ex in audit["raw_examples"].items():
            for e in ex:
                log(f"    {kind}: {e}")
        if total_raw and args.apply and args.limit is None:
            summary["errors"].append(f"audit: {total_raw} unwrapped affiliate links remain")
    except Exception as e:
        log(f"  ✗ Audit failed: {e}")
        summary["errors"].append(f"audit: {e}")

    log("")
    log("=" * 70)
    log("SUMMARY")
    log("=" * 70)
    log(json.dumps(summary, indent=2))
    write_step_summary(summary, audit)

    return 1 if summary["errors"] else 0


if __name__ == "__main__":
    sys.exit(main())

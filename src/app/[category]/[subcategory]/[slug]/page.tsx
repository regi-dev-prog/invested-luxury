// =============================================================================
// ARTICLE PAGE - Full SEO Implementation + Canonical URL Enforcement
// =============================================================================
// Route: /fashion/bags/[slug], /lifestyle/hotels/[slug], etc.
// =============================================================================
// CHANGES (April 2026):
// 1. Canonical URL computed from article's primary category, NOT from URL params
// 2. Non-canonical paths redirect 301 to canonical
// 3. SocialShare URL uses non-www domain
// 4. Related article links always use canonical paths
// =============================================================================


import { Metadata } from 'next'
import { relForExternalHref, retailerLabelFromUrl, resolveLink } from '@/lib/affiliateLinks'
import { notFound, permanentRedirect } from 'next/navigation'
import { client } from '@/sanity/lib/client'
import { urlFor, ogImageUrl } from '@/sanity/lib/image'
import { PortableText } from '@portabletext/react'
import Image from 'next/image'
import Link from 'next/link'
import {
  QuickBuyCard,
  SecondPickCard,
  StickyBuyBar,
  AuthorBox,
  TableOfContents,
  ProductSpecsBox,
} from '@/components/article'
import { getSubCategory, getParentCategory } from '@/lib/categories'
import SocialShare from '@/components/SocialShare'
import InstagramFollowCard from '@/components/InstagramFollowCard'

export const revalidate = 300;
const siteUrl = 'https://investedluxury.com'

// =============================================================================
// SANITY QUERY
// =============================================================================
const articleQuery = `*[_type == "article" && slug.current == $slug && status == "published"][0]{
  _id,
  title,
  subtitle,
  slug,
  excerpt,
  body,
  mainImage,
  // Safety net: an article published without publishedAt still shows a date
  // and emits datePublished. Studio now stamps publishedAt on Publish.
  "publishedAt": coalesce(publishedAt, _createdAt),
  updatedAt,
  articleType,
  "author": author->{name, slug, image, bio, credentials, "entityType": coalesce(entityType, "person")},
  "categories": categories[]->{title, slug, parentCategory},
  "seo": seo,
  schemaMarkup,
  faqSchema,
  productRating,
  "primaryProduct": primaryProduct->{
    _id,
    name,
    slug,
    price,
    currency,
    description,
    "brand": brand->{name, slug},
    "images": images,
    "specifications": specifications,
    "affiliateLinks": affiliateLinks
  },
  "secondPick": secondPick{
    label,
    note,
    "product": product->{
      _id,
      name,
      price,
      currency,
      "brand": brand->{name, slug},
      "affiliateLinks": affiliateLinks
    }
  },
  "featuredProducts": featuredProducts[]->{
    _id,
    name,
    slug,
    price,
    currency,
    "brand": brand->{name, slug},
    "image": images[0],
    "affiliateLink": coalesce(
      affiliateLinks[isPrimary == true && defined(url) && url != ""][0].url,
      affiliateLinks[defined(url) && url != "" && url != "https://www.mytheresa.com/"][0].url
    )
  },
  "relatedArticles": relatedArticles[]->{
    _id,
    title,
    slug,
    excerpt,
    mainImage,
    "category": categories[0]->{slug, parentCategory}
  }
}`

interface Props {
  params: {
    category: string
    subcategory: string
    slug: string
  }
}

// =============================================================================
// SAFE FETCH WRAPPER - Handles network failures gracefully
// =============================================================================
async function fetchArticle(slug: string) {
  try {
    const article = await client.fetch(articleQuery, { slug })
    return article
  } catch (error) {
    console.error('Failed to fetch article:', error)
    return null
  }
}

// =============================================================================
// HELPER: Compute canonical URL from article data
// =============================================================================
function getCanonicalPath(article: any, fallbackCategory: string, fallbackSubcategory: string): {
  parentSlug: string
  categorySlug: string
  canonicalUrl: string
} {
  const primaryCategory = article.categories?.[0]
  const parentSlug = (typeof primaryCategory?.parentCategory === 'string' && primaryCategory.parentCategory)
    || fallbackCategory
  const categorySlug = (primaryCategory?.slug?.current)
    || fallbackSubcategory

  return {
    parentSlug,
    categorySlug,
    canonicalUrl: `${siteUrl}/${parentSlug}/${categorySlug}/${article.slug?.current || ''}`,
  }
}

// =============================================================================
// GENERATE METADATA FOR SEO
// =============================================================================
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const article = await fetchArticle(params.slug)
  
  if (!article) {
    return { title: 'Article Not Found' }
  }

  // FIXED: Canonical URL computed from article data, not URL params
  const { canonicalUrl } = getCanonicalPath(article, params.category, params.subcategory)

  const ogImage = article.mainImage
    ? ogImageUrl(article.mainImage)
    : `${siteUrl}/og-image.jpg`

  const title = article.seo?.metaTitle || article.title
  const description = article.seo?.metaDescription || article.excerpt || ''

  return {
    title,
    description,
    authors: article.author ? [{ name: article.author.name }] : undefined,
    alternates: {
      canonical: canonicalUrl,
    },
    openGraph: {
      title,
      description,
      url: canonicalUrl,
      siteName: 'InvestedLuxury',
      type: 'article',
      publishedTime: article.publishedAt,
      modifiedTime: article.updatedAt || article.publishedAt,
      authors: article.author ? [article.author.name] : undefined,
      images: [
        {
          url: ogImage,
          width: 1200,
          height: 630,
          type: 'image/jpeg',
          alt: article.title,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [ogImage],
      creator: '@investedluxury',
    },
      robots: params.subcategory === 'products' 
      ? { index: false, follow: false }
      : {
          index: true,
          follow: true,
          'max-image-preview': 'large',
          'max-snippet': -1,
        },
  }
}

// =============================================================================
// HELPER FUNCTIONS
// =============================================================================

function formatDate(dateString?: string | null) {
  if (!dateString) return ''
  try {
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    })
  } catch {
    return ''
  }
}

function formatPrice(price?: number | null, currency: string = 'USD') {
  if (price == null) return 'Price on request'
  
  const symbols: Record<string, string> = { USD: '$', EUR: '€', GBP: '£' }
  try {
    return `${symbols[currency] || '$'}${price.toLocaleString()}`
  } catch {
    return `${symbols[currency] || '$'}${price}`
  }
}

// Transform Sanity product data for components
function transformProductData(product: any) {
  if (!product) return null
  
  const PLACEHOLDER_URLS = ['', 'https://www.mytheresa.com/', 'https://mytheresa.com/']
  const isValidLink = (link: any) =>
    link?.url && !PLACEHOLDER_URLS.includes(link.url)

  // Every buy placement (QuickBuyCard "Shop at", the specs box, StickyBuyBar)
  // takes the FIRST retailer in this array. Legacy products often list the
  // brand site or an unpartnered store first and the paid link later, so the
  // top button skipped the affiliate link. Rank: explicit isPrimary, then any
  // affiliate link, then other valid links, then placeholders. Stable within a tier.
  const isAffiliateUrl = (link: any) => {
    if (!isValidLink(link)) return false
    if (link.isAffiliate) return true
    try {
      return resolveLink(new URL(link.url), null, 'investedluxury.com')?.event === 'affiliate_link_click'
    } catch {
      return false
    }
  }
  const rank = (link: any) =>
    !isValidLink(link) ? 3 : link.isPrimary ? 0 : isAffiliateUrl(link) ? 1 : 2
  const byRank = (links: any[]): any[] =>
    links
      .map((link, i) => ({ link, i }))
      .sort((a, b) => rank(a.link) - rank(b.link) || a.i - b.i)
      .map(({ link }) => link)

  const retailers: any = byRank(product.affiliateLinks?.filter((link: any) => !link.isResale) || [])
  const resaleRetailers: any = byRank(product.affiliateLinks?.filter((link: any) => link.isResale) || [])

  const primaryRetailer =
    retailers.find((link: any) => link.isPrimary && isValidLink(link)) ||
    retailers.find(isValidLink) ||
    resaleRetailers.find((link: any) => link.isPrimary && isValidLink(link)) ||
    resaleRetailers.find(isValidLink)
  
  return {
    name: product.name || 'Unknown Product',
    brand: product.brand?.name,
    price: formatPrice(product.price, product.currency),
    image: product.images?.[0] ? urlFor(product.images[0]).width(400).height(400).url() : undefined,
    specs: product.specifications?.slice(0, 3).map((spec: any) => ({
      label: spec.label,
      value: spec.value,
    })) || [],
    allSpecs: product.specifications || [],
    retailers: retailers.map((link: any) => ({
      name: link.retailerName || link.retailer || retailerLabelFromUrl(link.url) || 'Retailer',
      url: link.url,
      price: link.price ? formatPrice(link.price, product.currency) : undefined,
      isResale: false,
    })),
    resaleRetailers: resaleRetailers.map((link: any) => ({
      name: link.retailerName || link.retailer || retailerLabelFromUrl(link.url) || 'Retailer',
      url: link.url,
      isResale: true,
    })),
    primaryLink: primaryRetailer?.url,
  }
}

// =============================================================================
// HELPER: Build canonical link for a related article
// =============================================================================
function getRelatedArticleHref(related: any, currentCategory: string, currentSubcategory: string): string {
  const cat = related.category
  const parentSlug = (typeof cat?.parentCategory === 'string' && cat.parentCategory)
    || currentCategory
  const categorySlug = cat?.slug?.current || currentSubcategory

  return `/${parentSlug}/${categorySlug}/${related.slug?.current || related.slug}`
}

// PortableText custom components
const portableTextComponents = {
  types: {
    imageRow: ({ value }: any) => {
      const imgs = (value?.images || []).filter((i: any) => i?.asset)
      if (!imgs.length) return null
      const cols = imgs.length >= 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
      return (
        <figure className="my-8">
          <div className={`grid grid-cols-1 ${cols} gap-3`}>
            {imgs.map((img: any) => (
              <div key={img._key} className="relative w-full overflow-hidden bg-cream">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={urlFor(img).width(800).url()}
                  alt={img.alt || ''}
                  loading="lazy"
                  className="w-full h-auto block"
                />
                {img.caption && !value.caption && (
                  <p className="mt-2 text-center text-sm text-gray-500 italic">{img.caption}</p>
                )}
              </div>
            ))}
          </div>
          {value.caption && (
            <figcaption className="mt-2 text-center text-sm text-gray-500 italic">
              {value.caption}
            </figcaption>
          )}
        </figure>
      )
    },
    image: ({ value }: any) => {
      if (!value?.asset) return null
      return (
        <figure className="my-8">
          <div className="relative w-full overflow-hidden bg-cream">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={urlFor(value).width(1200).url()}
              alt={value.alt || ''}
              className="w-full h-auto block"
            />
          </div>
          {value.caption && (
            <figcaption className="mt-2 text-center text-sm text-gray-500 italic">
              {value.caption}
            </figcaption>
          )}
        </figure>
      )
    },
    affiliateBanner: ({ value }: any) => {
      if (!value?.href || !value?.imageUrl) return null
      return (
        <div className="my-8 flex justify-center">
          <a href={value.href} target="_blank" rel="noopener sponsored" data-il-retailer={value.retailer}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={value.imageUrl} alt={value.alt || ''} className="max-w-full h-auto" />
          </a>
        </div>
      )
    },
    table: ({ value }: any) => {
      if (!value?.rows?.length) return null
      const headerRows = value.rows.filter((r: any) => r.isHeader)
      const bodyRows = value.rows.filter((r: any) => !r.isHeader)

      return (
        <figure className="my-8 overflow-x-auto">
          <table className="w-full text-left text-sm border-collapse">
            {headerRows.length > 0 && (
              <thead>
                {headerRows.map((row: any, i: number) => (
                  <tr key={row._key || `h${i}`} className="border-b-2 border-[#C9A227]">
                    {row.cells?.map((cell: any, j: number) => (
                      <th key={j} className="px-4 py-3 font-semibold text-black bg-[#FAF9F6]">
                        {typeof cell === 'string' ? cell : cell?.text || ''}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
            )}
            {bodyRows.length > 0 && (
              <tbody>
                {bodyRows.map((row: any, i: number) => (
                  <tr key={row._key || `b${i}`} className="border-b border-gray-200 hover:bg-gray-50 transition-colors">
                    {row.cells?.map((cell: any, j: number) => (
                      <td key={j} className="px-4 py-3 text-gray-700">
                        {typeof cell === 'string' ? cell : cell?.text || ''}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            )}
          </table>
          {value.caption && (
            <figcaption className="text-center text-sm text-gray-500 mt-2">
              {value.caption}
            </figcaption>
          )}
        </figure>
      )
    },
  },
  marks: {
    link: ({ children, value }: any) => {
      const isInternal = value?.href?.startsWith('/')
      const rel = isInternal ? undefined : relForExternalHref(value?.href)
      const target = value?.href?.startsWith('/') ? undefined : '_blank'
      return (
        <a 
          href={value?.href} 
          rel={rel} 
          target={target}
          className="text-[#C9A227] underline underline-offset-2 hover:text-black transition-colors"
        >
          {children}
        </a>
      )
    },
  },
  block: {
    h2: ({ children }: any) => (
      <h2 className="font-serif text-2xl md:text-3xl text-black mt-12 mb-4">{children}</h2>
    ),
    h3: ({ children }: any) => (
      <h3 className="font-serif text-xl md:text-2xl text-black mt-8 mb-3">{children}</h3>
    ),
    normal: ({ children }: any) => (
      <p className="text-charcoal leading-relaxed mb-4">{children}</p>
    ),
    blockquote: ({ children }: any) => (
      <blockquote className="border-l-4 border-[#C9A227] pl-6 my-8 italic text-charcoal">
        {children}
      </blockquote>
    ),
  },
  list: {
    bullet: ({ children }: any) => (
      <ul className="list-disc list-outside ml-6 mb-4 space-y-2 text-charcoal">{children}</ul>
    ),
    number: ({ children }: any) => (
      <ol className="list-decimal list-outside ml-6 mb-4 space-y-2 text-charcoal">{children}</ol>
    ),
  },
}

// =============================================================================
// PAGE COMPONENT
// =============================================================================
export default async function ArticlePage({ params }: Props) {
  const article = await fetchArticle(params.slug)
  
  if (!article) {
    notFound()
  }

  // =============================================================================
  // CANONICAL URL ENFORCEMENT
  // Redirect non-canonical paths to the canonical URL (301)
  // =============================================================================
  const { parentSlug, categorySlug, canonicalUrl } = getCanonicalPath(
    article,
    params.category,
    params.subcategory
  )

  if (params.category !== parentSlug || params.subcategory !== categorySlug) {
    permanentRedirect(`/${parentSlug}/${categorySlug}/${params.slug}`)
  }

  const parentCategory = getParentCategory(params.category)
  const subCategory = getSubCategory(params.subcategory)
  
  const isReview = article.articleType === 'review'

  // Show "Updated" only when updatedAt (set by hand in Sanity for substantive
  // refreshes) falls on a later calendar day than publishedAt.
  const showUpdated =
    !!article.updatedAt &&
    !!article.publishedAt &&
    formatDate(article.updatedAt) !== formatDate(article.publishedAt) &&
    new Date(article.updatedAt) > new Date(article.publishedAt)
  const productData = transformProductData(article.primaryProduct)
  const showAffiliateButtons = !!article.primaryProduct
  const secondPick = transformProductData(article.secondPick?.product)
  
  const ogImage = article.mainImage 
    ? urlFor(article.mainImage).width(1200).height(675).url()
    : `${siteUrl}/og-image.jpg`

  // =============================================================================
  // JSON-LD SCHEMAS
  // =============================================================================
  
  // Breadcrumb Schema
  const breadcrumbSchema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: "Home",
        item: siteUrl,
      },
      {
        "@type": "ListItem",
        position: 2,
        name: parentCategory?.title || params.category,
        item: `${siteUrl}/${params.category}`,
      },
      {
        "@type": "ListItem",
        position: 3,
        name: subCategory?.title || params.subcategory,
        item: `${siteUrl}/${params.category}/${params.subcategory}`,
      },
      {
        "@type": "ListItem",
        position: 4,
        name: article.title,
        item: canonicalUrl,
      },
    ],
  }

  // Product Schema for reviews
  let productSchemaForReview: any = null
  
  if (article.primaryProduct) {
    const product = article.primaryProduct
    const affiliateLinks = product.affiliateLinks || []
    
    const validOffers = affiliateLinks
      .filter((link: any) => !link.isResale && link.inStock !== false && link.url)
      .map((link: any) => ({
        "@type": "Offer",
        url: link.url,
        price: link.price || product.price,
        priceCurrency: product.currency || "USD",
        availability: "https://schema.org/InStock",
        seller: {
          "@type": "Organization",
          name: link.retailerName || link.retailer || retailerLabelFromUrl(link.url) || "Retailer",
        },
      }))

    const validPrices = validOffers
      .map((o: any) => o.price)
      .filter((p: any) => typeof p === 'number' && p > 0)

    productSchemaForReview = {
      "@type": "Product",
      name: product.name,
      description: product.description || article.excerpt,
      image: product.images?.[0] 
        ? urlFor(product.images[0]).width(800).url()
        : ogImage,
    }

    if (product.brand?.name) {
      productSchemaForReview.brand = {
        "@type": "Brand",
        name: product.brand.name,
      }
    }

    if (validOffers.length > 1 && validPrices.length > 0) {
      productSchemaForReview.offers = {
        "@type": "AggregateOffer",
        lowPrice: Math.min(...validPrices),
        highPrice: Math.max(...validPrices),
        priceCurrency: product.currency || "USD",
        offerCount: validOffers.length,
        availability: "https://schema.org/InStock",
        offers: validOffers,
      }
    } else if (validOffers.length === 1 && validPrices.length > 0) {
      productSchemaForReview.offers = validOffers[0]
    } else if (product.price && product.price > 0) {
      productSchemaForReview.offers = {
        "@type": "Offer",
        price: product.price,
        priceCurrency: product.currency || "USD",
        availability: "https://schema.org/InStock",
      }
    }

    // Google requires "price" or "priceSpecification" on every Offer. Products
    // with no price anywhere (services and variable-rate offerings such as
    // charter, IV therapy or fractional art) cannot produce a valid Product
    // entity, so we omit the schema rather than emit a priceless Offer that
    // fails both Product snippets and Merchant listings in Search Console.
    if (!productSchemaForReview.offers) {
      productSchemaForReview = null
    }
  }

  // Article/Review Schema
  // Only emit a Review type when we have a rating to attach. A Review without
  // reviewRating is invalid for Google, so an unrated review falls back to
  // Article and the Product is emitted as a standalone schema instead.
  const emitReview = isReview && !!article.productRating

  const articleSchema: any = {
    "@context": "https://schema.org",
    "@type": emitReview ? "Review" : "Article",
    headline: article.title,
    description: article.excerpt,
    // Google recommends 16:9, 4:3 and 1:1 crops for Article images; Discover
    // uses the 16:9 one, at least 1200px wide.
    image: article.mainImage
      ? [
          urlFor(article.mainImage).width(1200).height(675).url(),
          urlFor(article.mainImage).width(1200).height(900).url(),
          urlFor(article.mainImage).width(1200).height(1200).url(),
        ]
      : ogImage,
    datePublished: article.publishedAt,
    dateModified: article.updatedAt || article.publishedAt,
    // Editorial bylines are organizations, not people. There is no /author
    // route, so no author url is emitted (the old /author/<slug> url 404'd).
    author: article.author
      ? article.author.entityType === "organization"
        ? { "@type": "Organization", name: article.author.name, url: siteUrl }
        : { "@type": "Person", name: article.author.name }
      : { "@type": "Organization", name: "InvestedLuxury", url: siteUrl },
    publisher: {
      "@type": "Organization",
      name: "InvestedLuxury",
      logo: {
        "@type": "ImageObject",
        url: `${siteUrl}/logo.png`,
      },
    },
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": canonicalUrl,
    },
  }

  // Rated review: product lives inside the Review as itemReviewed (with rating).
  // Otherwise emit the Product standalone so Product / Merchant rich results stay valid.
  let standaloneProductSchema: any = null

  if (emitReview && productSchemaForReview) {
    articleSchema.itemReviewed = productSchemaForReview
    articleSchema.reviewRating = {
      "@type": "Rating",
      ratingValue: article.productRating,
      bestRating: 5,
      worstRating: 1,
    }
  } else if (productSchemaForReview) {
    standaloneProductSchema = {
      "@context": "https://schema.org",
      ...productSchemaForReview,
    }
  }

  return (
    <>
      {/* JSON-LD Schemas */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbSchema) }}
      />
      {article.faqSchema && (
       <script
         type="application/ld+json"
         dangerouslySetInnerHTML={{ __html: article.faqSchema }}
      />
     )}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(articleSchema) }}
      />
      {standaloneProductSchema && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(standaloneProductSchema) }}
        />
      )}

      <article className="min-h-screen">
        {/* Hero Section */}
        <header className="bg-white">
          <div className="max-w-4xl mx-auto px-4 pt-8 pb-6">
            {/* Breadcrumb */}
            <nav className="mb-6" aria-label="Breadcrumb">
              <ol className="flex items-center gap-2 text-sm text-gray-500">
                <li>
                  <Link href="/" className="hover:text-[#C9A227] transition-colors">
                    HOME
                  </Link>
                </li>
                <li>/</li>
                <li>
                  <Link 
                    href={`/${params.category}`} 
                    className="hover:text-[#C9A227] transition-colors uppercase"
                  >
                    {parentCategory?.title || params.category}
                  </Link>
                </li>
                <li>/</li>
                <li>
                  <Link 
                    href={`/${params.category}/${params.subcategory}`}
                    className="hover:text-[#C9A227] transition-colors uppercase"
                  >
                    {subCategory?.title || params.subcategory}
                  </Link>
                </li>
                <li>/</li>
                <li className="text-gray-700 truncate max-w-[200px]" title={article.title}>
                  {article.title.length > 30 ? `${article.title.substring(0, 30)}...` : article.title}
                </li>
              </ol>
            </nav>

            {/* Article Type Badge */}
            {isReview && (
              <span className="inline-block bg-black text-white text-xs font-medium px-3 py-1 uppercase tracking-wider mb-4">
                Review
              </span>
            )}

            {/* Title */}
            <h1 className="font-serif text-3xl md:text-4xl lg:text-5xl text-black mb-4 leading-tight">
              {article.title}
            </h1>

            {/* Subtitle */}
            {article.subtitle && (
              <p className="font-serif text-xl md:text-2xl text-gray-600 italic mb-6">
                {article.subtitle}
              </p>
            )}

            {/* Meta */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-500 mb-8">
              {article.author && (
                <span>By {article.author.name}</span>
              )}
              {article.publishedAt && (
                <>
                  <span className="w-1 h-1 bg-gray-400 rounded-full" />
                  <span>
                    {showUpdated && 'Published '}
                    <time dateTime={article.publishedAt}>
                      {formatDate(article.publishedAt)}
                    </time>
                  </span>
                </>
              )}
              {showUpdated && (
                <>
                  <span className="w-1 h-1 bg-gray-400 rounded-full" />
                  <span>
                    Updated{' '}
                    <time dateTime={article.updatedAt}>
                      {formatDate(article.updatedAt)}
                    </time>
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Main Image */}
          {article.mainImage && (
            <div className="w-full aspect-[16/9] md:aspect-[21/9] relative bg-cream">
              <Image
                src={urlFor(article.mainImage).width(1920).height(800).url()}
                alt={article.mainImage.alt || article.title}
                fill
                className="object-cover"
                priority
              />
            </div>
          )}
        </header>

        {/* Content */}
        <div className="max-w-4xl mx-auto px-4 py-12">
          {/* Quick Buy Card */}
          {showAffiliateButtons && productData && productData.retailers.length > 0 && (
            <QuickBuyCard
              productName={productData.name}
              price={productData.price}
              productImage={productData.image}
              specs={productData.specs}
              retailers={productData.retailers}
            />
          )}

          {/* Second pick: optional, set per article in Studio */}
          {secondPick?.primaryLink && (
            <SecondPickCard
              label={article.secondPick.label || undefined}
              productName={secondPick.name}
              price={secondPick.price}
              note={article.secondPick.note || undefined}
              retailerName={
                retailerLabelFromUrl(secondPick.primaryLink) || secondPick.brand || 'the brand'
              }
              url={secondPick.primaryLink}
            />
          )}

          {/* Table of Contents */}
          {article.body && (
            <TableOfContents content={article.body} />
          )}

          {/* Article Body, with Instagram follow card after the first table */}
          <div className="prose prose-lg max-w-none" id="full-review">
            {(() => {
              const blocks = Array.isArray(article.body) ? article.body : []
              const tableIndex = blocks.findIndex((block: any) => block?._type === 'table')
              if (tableIndex === -1) {
                return (
                  <>
                    <PortableText value={article.body} components={portableTextComponents} />
                    <InstagramFollowCard articleSlug={params.slug} />
                  </>
                )
              }
              return (
                <>
                  <PortableText
                    value={blocks.slice(0, tableIndex + 1)}
                    components={portableTextComponents}
                  />
                  <InstagramFollowCard articleSlug={params.slug} />
                  <PortableText
                    value={blocks.slice(tableIndex + 1)}
                    components={portableTextComponents}
                  />
                </>
              )
            })()}
          </div>

          {/* Product Specs Box */}
          {showAffiliateButtons && productData && productData.retailers.length > 0 && (
            <ProductSpecsBox
              productName={productData.name}
              brand={productData.brand}
              price={productData.price}
              specs={productData.allSpecs}
              retailers={productData.retailers}
              resaleRetailers={productData.resaleRetailers}
            />
          )}

          {/* Affiliate Disclosure */}
          <p className="text-sm text-gray-500 italic mt-12 pt-8 border-t border-gray-200">
            Disclosure: This article may contain affiliate links. If you purchase through these links, 
            InvestedLuxury may earn a commission at no additional cost to you. We only recommend 
            products we genuinely believe in.
          </p>

          {/* Social Share — FIXED: uses non-www canonical URL */}
          <SocialShare 
            url={canonicalUrl}
            title={article.title}
            description={article.excerpt || ''}
            image={article.mainImage ? urlFor(article.mainImage).width(1200).url() : ''}
          />

          {/* Author Box */}
          {article.author && (
            <AuthorBox
              name={article.author.name}
              bio={article.author.bio}
              image={article.author.image ? urlFor(article.author.image).width(100).height(100).url() : undefined}
              credentials={article.author.credentials}
            />
          )}
        </div>

        {/* Related Articles — FIXED: uses canonical paths */}
        {article.relatedArticles?.length > 0 && (
          <section className="bg-cream py-16">
            <div className="max-w-6xl mx-auto px-4">
              <h2 className="font-serif text-2xl md:text-3xl text-black mb-8 text-center">
                You Might Also Like
              </h2>
              <div className="grid md:grid-cols-3 gap-8">
                {article.relatedArticles.map((related: any) => (
                  <Link 
                    key={related._id}
                    href={getRelatedArticleHref(related, params.category, params.subcategory)}
                    className="group"
                  >
                    <div className="relative aspect-[4/3] overflow-hidden mb-4 bg-white">
                      {related.mainImage && (
                        <Image
                          src={urlFor(related.mainImage).width(400).height(300).url()}
                          alt={related.title}
                          fill
                          className="object-cover transition-transform duration-500 group-hover:scale-105"
                        />
                      )}
                    </div>
                    <h3 className="font-serif text-lg text-black group-hover:text-[#C9A227] transition-colors">
                      {related.title}
                    </h3>
                  </Link>
                ))}
              </div>
            </div>
          </section>
        )}

        {/* Sticky Buy Bar for Mobile */}
        {showAffiliateButtons && productData && productData.retailers[0] && (
  <StickyBuyBar
    productName={productData.name}
    price={productData.price}
    primaryLink={{
      url: productData.retailers[0].url,
      retailer: productData.retailers[0].name,
    }}
  />
)}
      </article>
    </>
  )
}

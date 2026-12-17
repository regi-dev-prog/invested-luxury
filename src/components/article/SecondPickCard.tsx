import { ExternalLink } from 'lucide-react'
import { isSponsoredHref } from '@/lib/affiliateLinks'

interface SecondPickCardProps {
  label?: string
  productName: string
  price: string
  note?: string
  retailerName: string
  url: string
}

/**
 * A second, smaller product card shown under QuickBuyCard.
 *
 * No onClick handler on purpose: the anchor is not marked data-il-tracked, so
 * OutboundClickTracker sends the GA4 event and writes the SubID, both with the
 * placement "second-pick".
 */
export default function SecondPickCard({
  label = 'Also worth a look',
  productName,
  price,
  note,
  retailerName,
  url,
}: SecondPickCardProps) {
  return (
    <div className="bg-white border border-gray-200 p-6 -mt-6 mb-10 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
      <div>
        <p className="text-xs uppercase tracking-widest text-gray-500 mb-2">{label}</p>
        <p className="font-serif text-xl text-black">
          <span className="mr-3">{productName}</span>
          <span className="text-[#C9A227] font-medium">{price}</span>
        </p>
        {note && <p className="text-sm text-gray-600 mt-2">{note}</p>}
      </div>
      <a
        href={url}
        target="_blank"
        rel={isSponsoredHref(url) ? 'sponsored noopener' : 'noopener noreferrer'}
        data-il-placement="second-pick"
        className="inline-flex items-center justify-center gap-2 px-6 py-3 border-2 border-black text-black font-medium tracking-wide hover:bg-black hover:text-white transition-colors flex-shrink-0"
      >
        Shop at {retailerName}
        <ExternalLink className="w-4 h-4" />
      </a>
    </div>
  )
}

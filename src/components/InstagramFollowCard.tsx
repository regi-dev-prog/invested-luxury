'use client';

import { trackInstagramFollow } from '@/lib/analytics';

export default function InstagramFollowCard({ articleSlug }: { articleSlug?: string }) {
  const utm = new URLSearchParams({
    utm_source: 'investedluxury',
    utm_medium: 'article_card',
    utm_campaign: articleSlug || 'site',
  });
  const href = `https://www.instagram.com/invested_luxury/?${utm.toString()}`;

  return (
    <aside className="my-10 border border-gold bg-white px-6 py-10 text-center md:px-10">
      <p className="text-xs font-medium uppercase tracking-widest text-gold">
        InvestedLuxury on Instagram
      </p>
      <p className="mt-4 font-serif text-title leading-snug text-black md:text-headline">
        We re-check these resale prices every week.
      </p>
      <div className="mx-auto mt-5 h-px w-16 bg-gold" />
      <p className="mx-auto mt-5 max-w-md text-body text-charcoal">
        Follow @invested_luxury for the next verdict, before you buy.
      </p>
      <a
        href={href}
        target="_blank"
        rel="noopener"
        onClick={() => trackInstagramFollow({ source: 'article_card', articleSlug })}
        className="btn-gold mt-7 inline-block"
      >
        Follow on Instagram
      </a>
    </aside>
  );
}

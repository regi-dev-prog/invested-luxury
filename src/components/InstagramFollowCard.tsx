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
    <aside className="my-10 bg-black text-white px-6 py-8 md:px-10 text-center">
      <p className="font-serif text-2xl md:text-3xl leading-snug">
        We re-check these resale prices every week.
      </p>
      <p className="mt-3 text-white/80">
        Follow @invested_luxury for the next verdict, before you buy.
      </p>
      <div className="mx-auto mt-5 h-px w-16 bg-[#C9A227]" />
      <a
        href={href}
        target="_blank"
        rel="noopener"
        onClick={() => trackInstagramFollow({ source: 'article_card', articleSlug })}
        className="mt-6 inline-block bg-[#C9A227] px-8 py-3 font-medium text-black transition-colors hover:bg-white"
      >
        Follow on Instagram
      </a>
    </aside>
  );
}

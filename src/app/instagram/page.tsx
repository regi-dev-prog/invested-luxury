import type { Metadata } from 'next';
import Link from 'next/link';
import FooterNewsletterForm from '@/components/FooterNewsletterForm';
import InstagramFollowCard from '@/components/InstagramFollowCard';

export const metadata: Metadata = {
  title: 'InvestedLuxury on Instagram | Luxury Resale Data',
  description:
    'Weekly resale verdicts on bags, jewelry, shoes and cashmere. No gifted. No sponsored. Just data.',
};

const verdicts = [
  {
    stat: '91%',
    title: 'Van Cleef Alhambra holds value best',
    body: 'The 5-motif Alhambra bracelet medians 91% of retail on resale listings checked 13 December 2026. Asking prices, not sold prices.',
    href: '/fashion/jewelry/best-jewelry-brands',
  },
  {
    stat: '23.7%',
    title: 'Prada patent loafers lose the shine premium',
    body: 'Across 1,110 resold pairs checked 7 December 2026, patent medians 23.7% of estimated retail. Black leather holds up far better.',
    href: '/fashion/shoes/prada-loafers',
  },
  {
    stat: '79%',
    title: 'Cartier Love: strong, not invincible',
    body: 'The Love bracelet medians 79% of retail across 19 Fashionphile listings checked 13 December 2026. Sellers receive less than asking.',
    href: '/fashion/jewelry/best-jewelry-brands',
  },
];

export default function InstagramPage() {
  return (
    <main className="bg-[#FAF8F5]">
      <section className="bg-black px-4 py-16 text-center text-white">
        <p className="font-serif text-4xl md:text-5xl">Luxury resale value, ranked.</p>
        <p className="mx-auto mt-4 max-w-2xl text-white/80">
          Cost per wear math and honest Buy or Skip verdicts on bags, jewelry, shoes and
          cashmere. No gifted. No sponsored. Just data.
        </p>
        <div className="mx-auto mt-8 max-w-2xl text-left">
          <InstagramFollowCard articleSlug="instagram-landing" />
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-16">
        <h2 className="text-center font-serif text-3xl text-black">Latest verdicts</h2>
        <div className="mt-10 grid gap-6 md:grid-cols-3">
          {verdicts.map((verdict) => (
            <article key={verdict.title} className="bg-white p-8 shadow-sm">
              <p className="font-serif text-5xl text-[#C9A227]">{verdict.stat}</p>
              <h3 className="mt-4 font-serif text-xl text-black">{verdict.title}</h3>
              <p className="mt-3 text-charcoal">{verdict.body}</p>
              <Link
                href={verdict.href}
                className="mt-5 inline-block font-medium text-black underline decoration-[#C9A227] underline-offset-4"
              >
                Read the full ranking
              </Link>
            </article>
          ))}
        </div>
      </section>

      <section className="bg-black px-4 py-16 text-center text-white">
        <h2 className="font-serif text-3xl">Get the weekly price check</h2>
        <p className="mx-auto mt-3 max-w-xl text-white/80">
          One short email with the resale prices that moved this week, before you buy.
        </p>
        <div className="mt-8">
          <FooterNewsletterForm source="instagram_landing" />
        </div>
      </section>
    </main>
  );
}

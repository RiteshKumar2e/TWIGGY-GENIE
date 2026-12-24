import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowRight, Menu, Star, X } from 'lucide-react';
import { Logo } from '../brand/Logo';
import { Carousel } from '../components/Carousel';
import { HeroVideo } from '../components/landing/HeroVideo';
import { HeroSearch } from '../components/landing/HeroSearch';
import { GranimSurface } from '../components/landing/GranimSurface';
import { PlateShowcase } from '../components/landing/PlateShowcase';
import { gsap, MOTION, motionAllowed, useGSAP } from '../animations/gsap/presets';
import { revealOnScroll, ScrollTrigger } from '../animations/gsap/scroll';
import { CUISINE_SLIDER, RESTAURANT_SLIDER } from '../animations/glide/sliderConfig';
import { usePublicSearch, type PublicRestaurant, type PublicSearchParams } from '../lib/publicCatalog';
import { CITIES, inr } from '../lib/format';
import { CONTACT_EMAIL } from '../lib/site';
import { useAuth } from '../store/auth';
import { MOBILE_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import cuisinesData from '../data/cuisines.json';

interface CuisineCategory { name: string; restaurant_count: number; dish_count: number; min_price: number; max_price: number }

// Stills taken from Pexels footage (Pexels License: free to use, no attribution required).
type Photo = { src: string; alt: string };
const CUISINE_IMAGE = {
  'North Indian': { src: '/media/cuisines/north-indian.jpg', alt: 'Copper bowls of creamy North Indian curry' },
  'South Indian': { src: '/media/cuisines/south-indian.jpg', alt: 'Curd rice topped with pomegranate, curry leaves and dried chillies' },
  Biryani: { src: '/media/cuisines/biryani.jpg', alt: 'A pot of biryani with fried onions and a crisp papad' },
  Chinese: { src: '/media/cuisines/chinese.jpg', alt: 'Stir-fried noodles being tossed in a steel wok' },
  'Street Food': { src: '/media/cuisines/street-food.jpg', alt: 'A vendor filling crisp pani puri shells' },
  Healthy: { src: '/media/cuisines/healthy.jpg', alt: 'Peas, carrots and cauliflower stirred into a light curry' },
  Desserts: { src: '/media/cuisines/desserts.jpg', alt: 'A tray of gulab jamun in warm syrup' },
  Seafood: { src: '/media/cuisines/seafood.jpg', alt: 'A fish steak simmering in red curry' },
} satisfies Record<string, Photo>;
const cuisineImage = (name: string): Photo | undefined => (CUISINE_IMAGE as Record<string, Photo>)[name];
/** Two stills per cuisine, alternated by restaurant, so neighbouring cards don't repeat a photo. */
const restaurantImage = (cuisine: string, id: string): string | undefined => {
  const base = cuisineImage(cuisine)?.src;
  return base && Number(id.replace(/D/g, '')) % 2 === 1 ? base.replace('.jpg', '-b.jpg') : base;
};
const CUISINES = (cuisinesData as CuisineCategory[]).filter((c) => cuisineImage(c.name));

const COLLECTIONS: { title: string; body: string; params: PublicSearchParams; discover: string; image: string; alt: string }[] = [
  { title: 'Jain kitchen', body: 'No onion, garlic or root vegetables, checked dish by dish rather than assumed from "veg".', params: { diet: 'jain' }, discover: 'diet=jain', image: '/media/cuisines/healthy.jpg', alt: CUISINE_IMAGE.Healthy.alt },
  { title: 'Under ₹200', body: 'Dishes priced at ₹200 or less, from chaat to biryani.', params: { max_price: 200 }, discover: 'max_price=200', image: '/media/cuisines/street-food.jpg', alt: CUISINE_IMAGE['Street Food'].alt },
  { title: 'Gentle on spice', body: 'Mild dishes rated 0–1 for heat, for children and quieter evenings.', params: { max_spice: 1 }, discover: 'max_spice=1', image: '/media/cuisines/south-indian.jpg', alt: CUISINE_IMAGE['South Indian'].alt },
  { title: 'Rated 4.5 and above', body: 'Restaurants their diners rate most highly.', params: { min_rating: 4.5 }, discover: 'min_rating=4.5', image: '/media/cuisines/biryani.jpg', alt: CUISINE_IMAGE.Biryani.alt },
];

const STEPS = [
  { n: '01', title: 'Discover', body: '“Pav bhaji under ₹150, Bengaluru.” Genie searches open restaurants that deliver to you.', example: 'Urban Junction 109 · Pav Bhaji (Regular) · ₹92' },
  { n: '02', title: 'Customize', body: 'Change quantities, swap dishes or tighten the budget in plain words.', example: 'Cart updated · 1 item · ₹92' },
  { n: '03', title: 'Review', body: 'Every line, fee and the delivery estimate before anything is placed.', example: '₹92 + ₹25 delivery + ₹5 platform = ₹122 · ~27 min' },
  { n: '04', title: 'Confirm', body: 'Only your own “yes” places the order. Change the cart and Genie asks again.', example: 'Order placed · tracking live' },
];

const LIFECYCLE = ['Placed', 'Accepted', 'Preparing', 'Out for delivery', 'Delivered'];

function EditorialHeading({ eyebrow, children, light }: { eyebrow: string; children: React.ReactNode; light?: boolean }) {
  return (
    <div data-scroll>
      <p className={`text-[11px] font-semibold uppercase tracking-[0.16em] ${light ? 'text-white/75' : 'text-brand'}`}>{eyebrow}</p>
      <h2 className={`mt-3 font-editorial text-[2rem] leading-[1.1] tracking-[-0.01em] md:text-[2.6rem] ${light ? 'text-white' : 'text-ink'}`}>{children}</h2>
    </div>
  );
}

function RestaurantCard({ r, to }: { r: PublicRestaurant; to: { to: string; state?: unknown } }) {
  const img = restaurantImage(r.cuisine, r.restaurant_id);
  return (
    <Link {...to} className="group block h-full overflow-hidden rounded-xl border border-line bg-surface transition-[transform,box-shadow] duration-300 hover:-translate-y-0.5 hover:shadow-[0_16px_32px_-20px_rgba(38,52,43,0.35)]">
      <div className="relative aspect-[4/3] overflow-hidden bg-subtle">
        {img && <img src={img} alt="" loading="lazy" className="size-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.04]" />}
        <span className="absolute left-3 top-3 rounded-full bg-surface/95 px-2.5 py-1 text-[11px] font-medium text-ink">{r.cuisine}</span>
      </div>
      <div className="space-y-1.5 p-4">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-[15px] font-semibold leading-snug text-ink">{r.name}</h3>
          {r.rating != null && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-success-soft px-1.5 py-0.5 text-xs font-semibold text-success">
              <Star className="size-3 fill-current" aria-hidden />{r.rating.toFixed(1)}
            </span>
          )}
        </div>
        <p className="line-clamp-1 text-xs text-muted">{r.top_matches.map((d) => d.name).join(' · ')}</p>
        <p className="text-xs text-ink-soft">
          {r.fastest_eta_minutes != null && <>~{r.fastest_eta_minutes} min · </>}from {inr(r.cheapest_eligible_price)} · {r.city}
        </p>
      </div>
    </Link>
  );
}

/** Phone layout of a restaurant: photo on the left, details on the right, full content width. */
function RestaurantRow({ r, to }: { r: PublicRestaurant; to: { to: string; state?: unknown } }) {
  const img = restaurantImage(r.cuisine, r.restaurant_id);
  return (
    <Link {...to} className="flex gap-3.5 overflow-hidden rounded-xl border border-line bg-surface p-2.5 active:bg-subtle">
      <div className="relative aspect-square w-[6.5rem] shrink-0 overflow-hidden rounded-lg bg-subtle min-[400px]:w-28">
        {img && <img src={img} alt="" loading="lazy" decoding="async" className="size-full object-cover" />}
      </div>
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-1 py-0.5 pr-1">
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-[15px] font-semibold leading-snug text-ink">{r.name}</h3>
          {r.rating != null && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-success-soft px-1.5 py-0.5 text-xs font-semibold text-success">
              <Star className="size-3 fill-current" aria-hidden />{r.rating.toFixed(1)}
            </span>
          )}
        </div>
        <p className="text-xs font-medium text-brand-deep">{r.cuisine}</p>
        <p className="line-clamp-1 text-xs text-muted">{r.top_matches.map((d) => d.name).join(' · ')}</p>
        <p className="text-xs text-ink-soft">
          {r.fastest_eta_minutes != null && <>~{r.fastest_eta_minutes} min · </>}from {inr(r.cheapest_eligible_price)} · {r.city}
        </p>
      </div>
    </Link>
  );
}

function CollectionCard({ c, href }: { c: (typeof COLLECTIONS)[number]; href: { to: string; state?: unknown } }) {
  const q = usePublicSearch({ ...c.params, page_size: 1 });
  return (
    <Link {...href} className="group relative flex min-h-[15rem] flex-col justify-end overflow-hidden rounded-xl p-5 text-white md:min-h-[18rem]">
      <img src={c.image} alt={c.alt} loading="lazy" className="absolute inset-0 -z-10 size-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.04]" />
      <div className="absolute inset-0 -z-10 bg-gradient-to-t from-[#1d2820]/85 via-[#1d2820]/35 to-transparent" />
      <p className="text-xs font-medium text-white/80">{q.data ? `${q.data.total_results} restaurants` : ' '}</p>
      <h3 className="mt-1 font-editorial text-2xl">{c.title}</h3>
      <p className="mt-1 max-w-sm text-sm text-white/85">{c.body}</p>
    </Link>
  );
}

export function Landing() {
  const signedIn = Boolean(useAuth((s) => s.token));
  const page = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const [solidNav, setSolidNav] = useState(false);
  const [city, setCity] = useState<string>('Bengaluru');
  const [restaurantArrows, setRestaurantArrows] = useState<HTMLDivElement | null>(null);
  const [cuisine, setCuisine] = useState<string | null>(null);
  const restaurants = usePublicSearch({ city, cuisine: cuisine ?? undefined, sort_by: 'rating', page_size: 12 });

  /** Ordering pages need an account: guests sign up first and are then taken where they were going. */
  const go = (path: string) => (signedIn ? { to: path } : { to: '/signup', state: { from: path } });

  useGSAP(
    () => {
      // Header: transparent over the film, solid ivory once the page moves.
      ScrollTrigger.create({ start: 'top -64', onToggle: (self) => setSolidNav(self.isActive) });
      if (!motionAllowed()) return;
      const tl = gsap.timeline({ defaults: { ease: 'power3.out' } });
      tl.from('[data-hero-media]', { scale: 1.06, duration: 2.4, ease: 'power2.out' }, 0)
        .from(header.current, { autoAlpha: 0, y: -12, duration: 0.6 }, 0.1)
        .from('[data-hero-line]', { yPercent: 105, duration: 0.9, stagger: 0.12 }, 0.2)
        .from('[data-hero-copy]', { autoAlpha: 0, y: 14, duration: 0.7 }, 0.55)
        .from('[data-hero-search]', { autoAlpha: 0, y: 18, duration: 0.7 }, 0.7)
        .from('[data-hero-cta]', { autoAlpha: 0, y: 10, duration: 0.5, stagger: 0.08 }, 0.85)
        .from('[data-hero-scroll]', { autoAlpha: 0, duration: 0.6 }, 1.2);
      return page.current ? revealOnScroll(page.current) : undefined;
    },
    { scope: page },
  );

  useGSAP(
    () => {
      if (!menuOpen || !motionAllowed()) return;
      gsap.from('[data-mobile-menu] > *', { autoAlpha: 0, y: -6, duration: MOTION.base, stagger: 0.04, ease: MOTION.ease });
    },
    { dependencies: [menuOpen], scope: page },
  );

  const pickCuisine = (name: string) => {
    setCuisine((c) => (c === name ? null : name));
    document.getElementById('restaurants')?.scrollIntoView({ behavior: motionAllowed() ? 'smooth' : 'auto' });
  };

  const navLink = `text-sm transition-colors ${solidNav ? 'text-ink-soft hover:text-ink' : 'text-white/85 hover:text-white'}`;

  return (
    <div ref={page} className="min-h-dvh bg-bg text-ink">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-[60] focus:rounded focus:bg-surface focus:px-3 focus:py-2">Skip to content</a>

      {/* Navigation */}
      <header ref={header} className={`fixed inset-x-0 top-0 z-50 transition-colors duration-300 ${solidNav || menuOpen ? 'border-b border-line bg-surface/97' : 'bg-gradient-to-b from-black/35 to-transparent'}`}>
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-8 px-5 md:px-8">
          <Link to="/welcome" aria-label="Twiggy Genie home" className="shrink-0">
            <Logo height={30} tone={solidNav || menuOpen ? 'light' : 'dark'} />
          </Link>
          <nav className="hidden items-center gap-7 md:flex" aria-label="Primary">
            <a href="#cuisines" className={navLink}>Cuisines</a>
            <a href="#restaurants" className={navLink}>Restaurants</a>
            <a href="#how-it-works" className={navLink}>How it works</a>
            <a href="#confidence" className={navLink}>Ordering safely</a>
          </nav>
          <div className="ml-auto hidden items-center gap-2 md:flex">
            {signedIn ? (
              <Link to="/genie" className="inline-flex h-9 items-center rounded-md bg-brand px-4 text-sm font-medium text-surface hover:bg-brand-deep">Open Twiggy</Link>
            ) : (
              <>
                <Link to="/login" className={`px-3 ${navLink}`}>Log in</Link>
                <Link to="/signup" className={`inline-flex h-9 items-center rounded-md border px-4 text-sm font-medium transition-colors ${solidNav ? 'border-line text-ink hover:bg-subtle' : 'border-white/50 text-white hover:bg-white/10'}`}>Sign up</Link>
              </>
            )}
          </div>
          <button
            type="button"
            className={`ml-auto inline-flex size-10 items-center justify-center rounded-md md:hidden ${solidNav || menuOpen ? 'text-ink' : 'text-white'}`}
            aria-expanded={menuOpen}
            aria-controls="mobile-menu"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            onClick={() => setMenuOpen((o) => !o)}
          >
            {menuOpen ? <X className="size-5" /> : <Menu className="size-5" />}
          </button>
        </div>
        {menuOpen && (
          <nav id="mobile-menu" data-mobile-menu className="flex flex-col gap-1 border-t border-line bg-surface px-5 pb-5 pt-2 md:hidden" aria-label="Mobile">
            {[['#cuisines', 'Cuisines'], ['#restaurants', 'Restaurants'], ['#how-it-works', 'How it works'], ['#confidence', 'Ordering safely']].map(([href, label]) => (
              <a key={href} href={href} onClick={() => setMenuOpen(false)} className="rounded-md px-2 py-2.5 text-[15px] text-ink-soft hover:bg-subtle">{label}</a>
            ))}
            <div className="mt-2 grid grid-cols-2 gap-2">
              {signedIn ? (
                <Link to="/genie" className="col-span-2 inline-flex h-11 items-center justify-center rounded-md bg-brand text-sm font-medium text-surface">Open Twiggy</Link>
              ) : (
                <>
                  <Link to="/login" className="inline-flex h-11 items-center justify-center rounded-md border border-line text-sm font-medium text-ink">Log in</Link>
                  <Link to="/signup" className="inline-flex h-11 items-center justify-center rounded-md bg-brand text-sm font-medium text-surface">Sign up</Link>
                </>
              )}
            </div>
          </nav>
        )}
      </header>

      <main id="main">
        {/* 1 · Cinematic hero */}
        <section className="relative isolate flex min-h-[100svh] items-end overflow-hidden bg-ink md:items-center" aria-labelledby="hero-title">
          <HeroVideo />
          {/* Shade only where the type sits; the food on the right stays bright. */}
          <div className="absolute inset-0 -z-10 bg-gradient-to-t from-[#18221b]/85 via-[#18221b]/35 to-[#18221b]/10 md:bg-gradient-to-r md:from-[#18221b]/75 md:via-[#18221b]/30 md:to-transparent" />
          <div className="mx-auto w-full max-w-7xl px-5 pb-24 pt-28 md:px-8 md:py-32">
            <div className="max-w-xl">
              <h1 id="hero-title" className="font-editorial text-[2.6rem] leading-[1.04] tracking-[-0.015em] text-white sm:text-5xl lg:text-[4.1rem]">
                <span className="block overflow-hidden pb-1"><span data-hero-line className="block">Good food.</span></span>
                <span className="block overflow-hidden pb-1"><span data-hero-line className="block">A little closer.</span></span>
              </h1>
              <p data-hero-copy className="mt-5 max-w-md text-[15px] leading-relaxed text-white/88 md:text-base">
                Discover exceptional food from restaurants around you. Find dishes that match your taste, dietary preferences and budget.
              </p>
              <div data-hero-search className="mt-7">
                <HeroSearch />
              </div>
              <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
                <span data-hero-cta>
                  <Link to="/restaurants" className="inline-flex h-11 items-center gap-2 rounded-md bg-surface px-5 text-sm font-semibold text-ink transition-colors hover:bg-sage-light">Explore restaurants <ArrowRight className="size-4" /></Link>
                </span>
              </div>
            </div>
          </div>
          <a href="#cuisines" data-hero-scroll className="absolute bottom-6 left-1/2 hidden -translate-x-1/2 flex-col items-center gap-1 text-[11px] uppercase tracking-[0.18em] text-white/70 hover:text-white md:flex" aria-label="Scroll to cuisines">
            Scroll <ArrowDown className="size-3.5" />
          </a>
        </section>

        {/* 2 · Explore by cuisine */}
        <section id="cuisines" className="scroll-mt-16 bg-bg">
          <div className="mx-auto max-w-7xl px-5 py-20 md:px-8 md:py-24">
            <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
              <EditorialHeading eyebrow="Explore by cuisine">Eight kitchens, one search.</EditorialHeading>
              <p data-scroll className="max-w-sm text-sm leading-relaxed text-ink-soft">Choose a cuisine to explore top-rated restaurants and dishes near you.</p>
            </div>
            <div className="mt-10" data-scroll>
              {isMobile ? (
                /* Phones: every cuisine as a full-width card, one below another; no sideways swiping. */
                <ul className="grid gap-3" aria-label="Cuisines">
                  {CUISINES.map((c) => (
                    <li key={c.name}>
                      <button
                        type="button"
                        onClick={() => pickCuisine(c.name)}
                        aria-pressed={cuisine === c.name}
                        className={`relative block aspect-[16/8] w-full overflow-hidden rounded-xl text-left min-[431px]:aspect-[16/7] ${cuisine === c.name ? 'ring-2 ring-brand ring-offset-2 ring-offset-bg' : ''}`}
                      >
                        <img src={cuisineImage(c.name)?.src} alt={cuisineImage(c.name)?.alt ?? ''} loading="lazy" decoding="async" className="absolute inset-0 size-full object-cover" />
                        <span className="absolute inset-0 bg-gradient-to-t from-[#18221b]/85 via-[#18221b]/25 to-transparent" />
                        <span className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 p-4 text-white">
                          <span className="min-w-0">
                            <span className="block font-editorial text-[1.4rem] leading-tight">{c.name}</span>
                            <span className="mt-0.5 block text-xs text-white/85">{c.restaurant_count} restaurants · {inr(c.min_price)}–{inr(c.max_price)}</span>
                          </span>
                          <span className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-3 text-xs font-medium ${cuisine === c.name ? 'bg-surface text-ink' : 'border border-white/50 text-white'}`}>
                            {cuisine === c.name ? 'Selected' : 'View'} <ArrowRight className="size-3.5" aria-hidden />
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
              <Carousel
                title="Cuisines"
                srOnlyTitle
                items={CUISINES}
                options={{ ...CUISINE_SLIDER, perView: 4, gap: 16, breakpoints: { 1100: { perView: 3 }, 760: { perView: 2.2 }, 480: { perView: 1.5 } } }}
                getKey={(c) => c.name}
                render={(c) => (
                  <button
                    type="button"
                    onClick={() => pickCuisine(c.name)}
                    aria-pressed={cuisine === c.name}
                    className={`group relative block aspect-[4/5] w-full overflow-hidden rounded-xl text-left ${cuisine === c.name ? 'ring-2 ring-brand ring-offset-2 ring-offset-bg' : ''}`}
                  >
                    <img src={cuisineImage(c.name)?.src} alt={cuisineImage(c.name)?.alt ?? ''} loading="lazy" className="absolute inset-0 size-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.05]" />
                    <span className="absolute inset-0 bg-gradient-to-t from-[#18221b]/80 via-transparent to-transparent" />
                    <span className="absolute inset-x-0 bottom-0 p-4 text-white">
                      <span className="block font-editorial text-xl">{c.name}</span>
                      <span className="block text-xs text-white/80">{c.restaurant_count} restaurants · {inr(c.min_price)}–{inr(c.max_price)}</span>
                    </span>
                  </button>
                )}
              />
              )}
            </div>
          </div>
        </section>

        {/* 3 · Restaurants worth discovering (live) */}
        <section id="restaurants" className="scroll-mt-16 border-y border-line bg-surface">
          <div className="mx-auto max-w-7xl px-5 py-20 md:px-8 md:py-24">
            <EditorialHeading eyebrow="Restaurants worth discovering">The top-rated restaurants near you.</EditorialHeading>
            <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="City">
              {CITIES.map((c) => (
                <button key={c} type="button" onClick={() => setCity(c)} aria-pressed={city === c} className={`h-9 rounded-full border px-4 text-sm transition-colors ${city === c ? 'border-brand bg-brand text-surface' : 'border-line bg-surface text-ink-soft hover:border-sage hover:text-ink'}`}>
                  {c}
                </button>
              ))}
              {cuisine && (
                <button type="button" onClick={() => setCuisine(null)} className="ml-1 inline-flex h-9 items-center gap-1.5 rounded-full bg-brand-soft px-3 text-sm text-brand-deep">
                  {cuisine} <X className="size-3.5" aria-label="Clear cuisine" />
                </button>
              )}
            </div>
            {/* The restaurant carousel's prev/next buttons, level with the city pills. */}
            <div ref={setRestaurantArrows} className="ml-auto" />
            </div>
            <div className="mt-8 min-h-[22rem]">
              {restaurants.isLoading && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-busy="true" aria-label="Loading restaurants">
                  {Array.from({ length: 4 }, (_, i) => <div key={i} className="h-80 animate-pulse rounded-xl bg-subtle max-md:h-32" />)}
                </div>
              )}
              {restaurants.isError && (
                <p className="rounded-xl border border-line bg-bg p-6 text-sm text-ink-soft">We couldn't load restaurants right now. Check your connection and try again.</p>
              )}
              {restaurants.data && restaurants.data.results.length === 0 && (
                <p className="rounded-xl border border-line bg-bg p-6 text-sm text-ink-soft">No open {cuisine ?? ''} restaurants in {city} at the moment. Try another city or cuisine.</p>
              )}
              {restaurants.data && restaurants.data.results.length > 0 && isMobile && (
                <ul className="grid gap-3" aria-label={`Top rated restaurants in ${city}`}>
                  {restaurants.data.results.map((r) => (
                    <li key={r.restaurant_id}><RestaurantRow r={r} to={{ to: `/restaurants/${r.restaurant_id}` }} /></li>
                  ))}
                </ul>
              )}
              {restaurants.data && restaurants.data.results.length > 0 && !isMobile && (
                <Carousel
                  key={`${city}-${cuisine}`}
                  title={`Top rated restaurants in ${city}`}
                  srOnlyTitle
                  items={restaurants.data.results}
                  options={RESTAURANT_SLIDER}
                  getKey={(r) => r.restaurant_id}
                  render={(r) => <RestaurantCard r={r} to={{ to: `/restaurants/${r.restaurant_id}` }} />}
                  controlsIn={restaurantArrows}
                />
              )}
            </div>
            <p className="mt-6 text-xs text-muted">Delivery times are estimated from the city centre. Enter your address at checkout for exact times. Images are for illustrative purposes.</p>
          </div>
        </section>

        {/* 4 · A better way to discover food */}
        <section className="bg-bg">
          <div className="mx-auto grid max-w-7xl items-center gap-12 px-5 py-20 md:grid-cols-2 md:gap-16 md:px-8 md:py-28">
            <figure data-scroll="image" className="overflow-hidden rounded-2xl">
              <img src="/media/editorial-table.jpg" alt="Two bowls of curry and a plate of rice set out on a restaurant table" loading="lazy" className="aspect-[4/3] w-full object-cover" />
            </figure>
            <div>
              <EditorialHeading eyebrow="A better way to discover food">Built around what you eat, and what you don't.</EditorialHeading>
              <dl data-scroll="stagger" className="mt-8 divide-y divide-line border-y border-line">
                {[
                  ['Vegetarian, eggetarian or non-veg', 'Set it once. Menus, search and Genie follow it everywhere.'],
                  ['Jain, properly', 'Jain is checked on its own, not treated as another word for vegetarian.'],
                  ['Allergens filtered out', 'Gluten, dairy, nuts, soy, egg and shellfish. Dishes with missing allergen data are left out rather than guessed.'],
                  ['A budget that holds', 'Set a limit and see the full total, fees included, before you commit.'],
                ].map(([t, b]) => (
                  <div key={t} className="py-4">
                    <dt className="text-[15px] font-semibold text-ink">{t}</dt>
                    <dd className="mt-1 text-sm leading-relaxed text-ink-soft">{b}</dd>
                  </div>
                ))}
              </dl>
              <p id="allergen-note" data-scroll className="mt-6 scroll-mt-24 border-l-2 border-brand pl-4 text-xs leading-relaxed text-muted">
                Allergen filtering relies on information provided by restaurants. Because kitchen environments vary, please confirm directly with the restaurant if you have a severe allergy.
              </p>
            </div>
          </div>
        </section>

        {/* 5 · Featured collections (live counts) */}
        <section className="border-y border-line bg-surface">
          <div className="mx-auto max-w-7xl px-5 py-20 md:px-8 md:py-24">
            <EditorialHeading eyebrow="Featured collections">Start with how you'd like to eat.</EditorialHeading>
            <div data-scroll="stagger" className="mt-10 grid gap-4 sm:grid-cols-2">
              {COLLECTIONS.map((c) => <CollectionCard key={c.title} c={c} href={{ to: `/restaurants?${c.discover}` }} />)}
            </div>
          </div>
        </section>

        {/* 6 · Conversational ordering */}
        <section id="how-it-works" className="scroll-mt-16 bg-bg px-3 py-3 md:px-6 md:py-6">
          <GranimSurface className="mx-auto max-w-7xl rounded-2xl">
            <div className="grid gap-12 px-5 py-16 md:grid-cols-[0.9fr_1.1fr] md:gap-16 md:px-12 md:py-20">
              <div>
                <EditorialHeading eyebrow="Meet Genie">Say what you're hungry for. Genie does the legwork.</EditorialHeading>
                <p data-scroll className="mt-5 max-w-md text-[15px] leading-relaxed text-ink-soft">
                  Genie is a faster way to order: it searches, builds your cart, and prepares your order from your favorite spots. You always review and confirm before checkout.
                </p>
                <Link data-scroll {...go('/genie')} className="mt-7 inline-flex h-11 items-center gap-2 rounded-md bg-brand px-5 text-sm font-medium text-surface transition-colors hover:bg-brand-deep">
                  Order with Genie <ArrowRight className="size-4" />
                </Link>
              </div>
              <ol data-scroll="stagger" className="relative space-y-3">
                {STEPS.map((s, i) => (
                  <li key={s.n} className="relative grid grid-cols-[2.5rem_1fr] gap-4 rounded-xl border border-line bg-surface/90 p-4">
                    <span className="font-editorial text-xl text-brand">{s.n}</span>
                    <div>
                      <h3 className="text-[15px] font-semibold text-ink">{s.title}{i < STEPS.length - 1 && <span className="ml-2 text-muted" aria-hidden>→</span>}</h3>
                      <p className="mt-0.5 text-sm text-ink-soft">{s.body}</p>
                      <p className="mt-2 inline-block rounded bg-subtle px-2 py-1 font-mono text-[11.5px] text-ink-soft">{s.example}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </GranimSurface>
        </section>

        {/* 7 · Order with confidence (three.js) */}
        <section id="confidence" className="scroll-mt-16 bg-bg">
          <div className="mx-auto grid max-w-7xl items-center gap-12 px-5 py-20 md:grid-cols-2 md:gap-16 md:px-8 md:py-28">
            <div data-scroll className="order-2 md:order-1">
              <PlateShowcase />
            </div>
            <div className="order-1 md:order-2">
              <EditorialHeading eyebrow="Order with confidence">What you see is exactly what you get.</EditorialHeading>
              <dl data-scroll="stagger" className="mt-8 space-y-6">
                <div>
                  <dt className="text-[15px] font-semibold text-ink">Review the whole cart</dt>
                  <dd className="mt-1 text-sm leading-relaxed text-ink-soft">Items, quantities, delivery and platform fees, the total and the estimated arrival, all on one screen.</dd>
                </div>
                <div>
                  <dt className="text-[15px] font-semibold text-ink">Confirm it yourself</dt>
                  <dd className="mt-1 text-sm leading-relaxed text-ink-soft">Each confirmation is single-use and tied to the cart you reviewed. Orders above ₹2,000 ask twice.</dd>
                </div>
                <div>
                  <dt className="text-[15px] font-semibold text-ink">Follow it to your door</dt>
                  <dd className="mt-2">
                    <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-2 text-xs text-ink-soft">
                      {LIFECYCLE.map((s, i) => (
                        <li key={s} className="flex items-center gap-1.5">
                          <span className={`rounded-full border px-2.5 py-1 ${i === LIFECYCLE.length - 1 ? 'border-brand bg-brand-soft text-brand-deep' : 'border-line bg-surface'}`}>{s}</span>
                          {i < LIFECYCLE.length - 1 && <span className="text-sage" aria-hidden>—</span>}
                        </li>
                      ))}
                    </ol>
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </section>

        {/* 8 · Final CTA */}
        <section className="relative isolate overflow-hidden">
          <img data-scroll="image" src="/media/cta-serving.jpg" alt="Curry being spooned over a plate of rice at a sunlit table" loading="lazy" className="absolute inset-0 -z-20 size-full object-cover" />
          <div className="absolute inset-0 -z-10 bg-gradient-to-r from-[#18221b]/80 via-[#18221b]/50 to-[#18221b]/20" />
          <div className="mx-auto max-w-7xl px-5 py-24 md:px-8 md:py-32">
            <div className="max-w-lg">
              <EditorialHeading eyebrow="Hungry yet?" light>Dinner is one search away.</EditorialHeading>
              <p data-scroll className="mt-4 text-[15px] text-white/85">120 restaurants across six cities, filtered to the way you eat.</p>
              <div data-scroll className="mt-7">
                <Link to="/restaurants" className="inline-flex h-11 items-center gap-2 rounded-md bg-surface px-5 text-sm font-semibold text-ink hover:bg-sage-light">Explore restaurants <ArrowRight className="size-4" /></Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* 9 · Footer */}
      <footer className="bg-ink text-white/75">
        <div className="mx-auto max-w-7xl px-5 py-14 md:px-8">
          <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr_1fr]">
            <div className="max-w-xs space-y-3">
              <Logo height={28} tone="dark" />
              <p className="text-sm leading-relaxed">Restaurant discovery and food ordering built around your diet, allergies and budget.</p>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-white">Discover</h3>
              <ul className="mt-4 space-y-2.5 text-sm">
                <li><a href="#cuisines" className="hover:text-white">Cuisines</a></li>
                <li><a href="#restaurants" className="hover:text-white">Restaurants</a></li>
                <li><a href="#how-it-works" className="hover:text-white">How Genie works</a></li>
              </ul>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-white">Account</h3>
              <ul className="mt-4 space-y-2.5 text-sm">
                <li><Link to="/login" className="hover:text-white">Log in</Link></li>
                <li><Link to="/signup" className="hover:text-white">Create an account</Link></li>
                <li><Link {...go('/orders')} className="hover:text-white">Your orders</Link></li>
              </ul>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-white">Support</h3>
              <ul className="mt-4 space-y-2.5 text-sm">
                <li><a href="#allergen-note" className="hover:text-white">Allergen information</a></li>
                <li><Link to="/privacy" className="hover:text-white">Privacy policy</Link></li>
                <li><Link to="/terms" className="hover:text-white">Terms of use</Link></li>
                {CONTACT_EMAIL && <li><a href={`mailto:${CONTACT_EMAIL}`} className="hover:text-white">{CONTACT_EMAIL}</a></li>}
              </ul>
            </div>
          </div>
          <div className="mt-12 flex flex-wrap items-center justify-between gap-3 border-t border-white/15 pt-6 text-xs text-white/60">
            <span>© {new Date().getFullYear()} Twiggy Genie</span>
            <span>Bengaluru · Mumbai · Delhi · Hyderabad · Chennai · Pune</span>
            <span>Food footage: Pexels</span>
          </div>
        </div>
      </footer>
    </div>
  );
}

import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, MapPin, Menu, Search, X } from 'lucide-react';
import { Logo } from '../brand/Logo';
import { Carousel } from '../components/Carousel';
import { CUISINE_SLIDER } from '../animations/glide/sliderConfig';
import { useReveal } from '../animations/hooks/useReveal';
import featuredRestaurants from '../data/featuredRestaurants.json';
import cuisinesData from '../data/cuisines.json';

interface FeaturedRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number | null;
  price_band: number | null;
  open_hours: string | null;
  is_open: boolean;
  dish_count: number;
  min_price: number;
  max_price: number;
  veg_count: number;
  jain_count: number;
}

interface CuisineCategory {
  name: string;
  restaurant_count: number;
  dish_count: number;
  min_price: number;
  max_price: number;
}

const SUPPORTED_CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;
const RESTAURANTS = featuredRestaurants as FeaturedRestaurant[];
const CUISINES = cuisinesData as CuisineCategory[];
const FILTER_CITIES = ['All cities', ...SUPPORTED_CITIES];

const COVER_TONE: Record<string, { bg: string; fg: string; rule: string }> = {
  'South Indian': { bg: '#E6EADB', fg: '#3A4A38', rule: '#C8D3BC' },
  'North Indian': { bg: '#DCE5D7', fg: '#344437', rule: '#BCCAB5' },
  Biryani: { bg: '#EFE6D6', fg: '#5D482A', rule: '#DDD0BA' },
  Chinese: { bg: '#EADFD9', fg: '#5E3F39', rule: '#D6C4BC' },
  'Street Food': { bg: '#F0E8D4', fg: '#5F4F28', rule: '#DED3B6' },
  Healthy: { bg: '#DDE8DA', fg: '#35503B', rule: '#BED1BA' },
  Desserts: { bg: '#EFE3E1', fg: '#5E3F44', rule: '#DBC9C6' },
  Seafood: { bg: '#DCE6E4', fg: '#324C47', rule: '#BDCFCB' },
};

const PERSONALIZATION_ITEMS = [
  {
    title: 'Vegetarian, Jain, eggetarian and non-vegetarian preferences',
    body: 'Dietary profiles are applied across menus and cart updates, with Jain requirements checked separately from standard vegetarian dishes.',
  },
  {
    title: 'Allergen filtering',
    body: 'Declared allergens are filtered out during discovery and re-checked on every cart change before an order can be confirmed.',
  },
  {
    title: 'Budget-based discovery',
    body: 'Filter dishes by price and inspect full order totals — including delivery and platform fees — before checkout.',
  },
  {
    title: 'Delivery-time preferences',
    body: 'Estimates combine kitchen preparation time with approximate travel distance and note whenever a figure is approximate.',
  },
];

const ORDERING_STEPS = [
  {
    number: '01',
    title: 'Tell Twiggy what you are craving.',
    body: 'Describe a cuisine, spice level, budget or delivery window in plain language — or search directly by city and restaurant.',
  },
  {
    number: '02',
    title: 'Discover matching restaurant dishes.',
    body: 'Browse results already filtered to your saved dietary preferences and declared allergen exclusions.',
  },
  {
    number: '03',
    title: 'Customize your cart.',
    body: 'Add dishes, adjust quantities, and check how each change affects eligibility and subtotal.',
  },
  {
    number: '04',
    title: 'Review the complete order.',
    body: 'Inspect every line item, delivery fee, platform fee, and estimated arrival window before deciding.',
  },
  {
    number: '05',
    title: 'Confirm before placing the order.',
    body: 'Nothing is submitted until you explicitly approve the preview. Any cart change invalidates a previous confirmation.',
  },
];

const TRUST_POINTS = [
  {
    title: 'Your cart belongs to your account',
    body: 'Every cart, preview, and order is scoped strictly to your signed-in account.',
  },
  {
    title: 'Dietary and allergen preferences are considered',
    body: 'Menu eligibility is checked against your profile during discovery, cart edits, and checkout.',
  },
  {
    title: 'Order totals are visible before checkout',
    body: 'Item prices, delivery fees, and platform fees are shown transparently before confirmation.',
  },
  {
    title: 'Explicit confirmation is required',
    body: 'Each preview issues a single-use confirmation bound to that exact cart. High-value orders over ₹2,000 require an extra acknowledgement.',
  },
  {
    title: 'Order status can be tracked',
    body: 'Follow each placed order from acceptance and preparation through dispatch and delivery.',
  },
];

function formatInitials(name: string): string {
  return name
    .replace(/\d+/g, '')
    .trim()
    .split(/\s+/)
    .map((word) => word[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

export function Landing() {
  const revealRef = useReveal<HTMLDivElement>([]);
  const navigate = useNavigate();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Location-based search state
  const [searchCity, setSearchCity] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFeedback, setSearchFeedback] = useState<string | null>(null);

  // Popular restaurants city filter
  const [selectedCity, setSelectedCity] = useState<string>('All cities');

  const visibleRestaurants =
    selectedCity === 'All cities'
      ? RESTAURANTS
      : RESTAURANTS.filter((r) => r.city === selectedCity);

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    const params = new URLSearchParams();
    if (searchCity) params.set('city', searchCity);
    const trimmed = searchQuery.trim();
    if (trimmed) params.set('query', trimmed);
    if (!searchCity && !trimmed) {
      setSearchFeedback('Choose a city or enter a dish, cuisine, or restaurant to narrow results — or open the full directory.');
      return;
    }
    setSearchFeedback(null);
    navigate(`/restaurants?${params.toString()}`);
  };

  const handleClearSearch = () => {
    setSearchCity('');
    setSearchQuery('');
    setSearchFeedback(null);
  };

  return (
    <div id="top" ref={revealRef} className="min-h-dvh bg-surface text-ink">
      {/* Section A — Professional Navigation */}
      <header className="sticky top-0 z-40 border-b border-line bg-surface/95">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-6 px-5 md:px-8">
          <a href="#top" aria-label="Twiggy Genie home" className="shrink-0">
            <Logo height={30} />
          </a>

          <nav
            aria-label="Primary"
            className="hidden items-center gap-7 text-sm text-ink-soft md:flex"
          >
            <a href="#top" className="transition-colors hover:text-ink">
              Home
            </a>
            <a href="#categories" className="transition-colors hover:text-ink">
              Explore
            </a>
            <a href="#restaurants" className="transition-colors hover:text-ink">
              Restaurants
            </a>
            <a href="#how-it-works" className="transition-colors hover:text-ink">
              How it works
            </a>
          </nav>

          <div className="hidden items-center gap-5 md:flex">
            <Link
              to="/login"
              className="text-sm font-medium text-ink-soft transition-colors hover:text-ink"
            >
              Login
            </Link>
            <Link
              to="/signup"
              className="inline-flex h-9 items-center rounded-md bg-brand px-4 text-sm font-medium text-surface transition-colors hover:bg-brand-deep"
            >
              Start ordering
            </Link>
          </div>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="inline-flex size-9 items-center justify-center rounded-md border border-line text-ink md:hidden"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
          >
            {mobileMenuOpen ? <X className="size-4" /> : <Menu className="size-4" />}
          </button>
        </div>

        {mobileMenuOpen && (
          <div className="border-t border-line bg-surface px-5 py-4 md:hidden">
            <nav aria-label="Mobile primary" className="flex flex-col gap-3 text-sm text-ink-soft">
              <a href="#top" onClick={() => setMobileMenuOpen(false)} className="py-1 hover:text-ink">
                Home
              </a>
              <a
                href="#categories"
                onClick={() => setMobileMenuOpen(false)}
                className="py-1 hover:text-ink"
              >
                Explore
              </a>
              <a
                href="#restaurants"
                onClick={() => setMobileMenuOpen(false)}
                className="py-1 hover:text-ink"
              >
                Restaurants
              </a>
              <a
                href="#how-it-works"
                onClick={() => setMobileMenuOpen(false)}
                className="py-1 hover:text-ink"
              >
                How it works
              </a>
            </nav>
            <div className="mt-4 flex flex-col gap-2.5 border-t border-line pt-4">
              <Link
                to="/login"
                onClick={() => setMobileMenuOpen(false)}
                className="inline-flex h-10 items-center justify-center rounded-md border border-line bg-surface text-sm font-medium text-ink"
              >
                Login
              </Link>
              <Link
                to="/signup"
                onClick={() => setMobileMenuOpen(false)}
                className="inline-flex h-10 items-center justify-center rounded-md bg-brand text-sm font-medium text-surface"
              >
                Start ordering
              </Link>
            </div>
          </div>
        )}
      </header>

      <main>
        {/* Section B & C — Editorial Hero + Functional Location-Based Search */}
        <section className="border-b border-line bg-surface">
          <div className="mx-auto max-w-6xl px-5 pb-12 pt-10 md:px-8 md:pb-16 md:pt-14">
            <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between" data-reveal>
              <div className="max-w-2xl">
                <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
                  Restaurant discovery &amp; thoughtful food ordering
                </p>
                <h1
                  className="mt-3 text-[2.45rem] font-normal leading-[1.08] tracking-[-0.02em] text-ink sm:text-[3.1rem] md:text-[3.5rem]"
                  style={{ fontFamily: 'var(--font-editorial)' }}
                >
                  Good food. Your way.
                </h1>
                <p className="mt-4 max-w-xl text-[15.5px] leading-[1.68] text-ink-soft md:text-base">
                  Discover great food from restaurants around you. Find dishes that fit your
                  preferences, dietary needs and budget, all in one place.
                </p>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-5 pb-1">
                <Link
                  to="/restaurants"
                  className="inline-flex h-11 items-center gap-2 rounded-md bg-brand px-6 text-sm font-medium text-surface transition-colors hover:bg-brand-deep"
                >
                  Explore restaurants
                  <ArrowRight className="size-4" strokeWidth={1.75} />
                </Link>
                <a
                  href="#how-it-works"
                  className="inline-flex h-11 items-center border-b border-ink/30 pb-0.5 text-sm font-medium text-ink transition-colors hover:border-brand hover:text-brand-deep"
                >
                  How it works
                </a>
              </div>
            </div>

            {/* Section C — Functional Location-Based Restaurant Search */}
            <form
              onSubmit={handleSearchSubmit}
              aria-label="Search restaurants and dishes"
              className="mt-8 rounded-lg border border-line bg-bg p-3 md:p-3.5"
              data-reveal
            >
              <div className="grid gap-3 md:grid-cols-[220px_1fr_auto] md:items-center">
                <div className="relative">
                  <label htmlFor="hero-city" className="sr-only">
                    City
                  </label>
                  <MapPin
                    className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <select
                    id="hero-city"
                    value={searchCity}
                    onChange={(e) => {
                      setSearchCity(e.target.value);
                      setSearchFeedback(null);
                    }}
                    className="input h-11 pl-9 pr-8 text-sm"
                  >
                    <option value="">All supported cities</option>
                    {SUPPORTED_CITIES.map((city) => (
                      <option key={city} value={city}>
                        {city}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="relative">
                  <label htmlFor="hero-query" className="sr-only">
                    Search restaurants, cuisines, or dishes
                  </label>
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <input
                    id="hero-query"
                    type="text"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setSearchFeedback(null);
                    }}
                    placeholder="Search dishes, cuisines or restaurants (e.g. biryani, dosa)"
                    className="input h-11 pl-9 pr-10 text-sm"
                  />
                  {(searchCity || searchQuery) && (
                    <button
                      type="button"
                      onClick={handleClearSearch}
                      aria-label="Clear search"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted hover:text-ink"
                    >
                      <X className="size-4" />
                    </button>
                  )}
                </div>

                <button
                  type="submit"
                  className="inline-flex h-11 items-center justify-center rounded-md bg-ink px-6 text-sm font-medium text-surface transition-colors hover:bg-brand-deep"
                >
                  Find food
                </button>
              </div>
              {searchFeedback && (
                <p className="mt-2.5 text-xs text-ink-soft" role="status">
                  {searchFeedback}
                </p>
              )}
            </form>

            {/* Editorial Hero Food Photograph */}
            <figure className="mt-8 md:mt-10" data-reveal>
              <div className="overflow-hidden rounded-lg border border-line bg-subtle">
                <img
                  src="/images/hero-table.jpg"
                  alt="Flaky golden paratha, cumin-tempered dal, mint-coriander chutney, pickled onions and roasted vegetables served in handmade stoneware on pale linen"
                  className="aspect-[16/10] w-full object-cover object-center md:aspect-[16/9]"
                  loading="eager"
                />
              </div>
              <figcaption className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                <span>
                  120 restaurants · 3,000 dishes · Bengaluru, Mumbai, Delhi, Hyderabad, Pune &amp;
                  Chennai
                </span>
                <span>Select a city above to filter live menus</span>
              </figcaption>
            </figure>
          </div>
        </section>

        {/* Section D — Real Food Categories (Glide.js carousel) */}
        <section id="categories" className="scroll-mt-20 border-b border-line bg-bg">
          <div className="mx-auto max-w-6xl px-5 py-14 md:px-8 md:py-16" data-reveal>
            <Carousel
              title="Browse by cuisine"
              subtitle="Eight cuisines across 120 restaurants and 3,000 dishes."
              items={CUISINES}
              options={CUISINE_SLIDER}
              getKey={(c) => c.name}
              render={(category) => {
                const tone = COVER_TONE[category.name] ?? {
                  bg: '#EEF1E8',
                  fg: '#3D4B41',
                  rule: '#D5DCCF',
                };
                return (
                  <Link
                    to={`/restaurants?cuisine=${encodeURIComponent(category.name)}`}
                    className="group flex h-full flex-col justify-between rounded-md border border-line bg-surface p-4 transition-colors hover:border-sage"
                  >
                    <div
                      className="flex aspect-[16/10] items-end rounded-sm p-3"
                      style={{ backgroundColor: tone.bg }}
                      aria-hidden="true"
                    >
                      <span
                        className="text-lg font-normal leading-tight"
                        style={{ color: tone.fg, fontFamily: 'var(--font-editorial)' }}
                      >
                        {category.name}
                      </span>
                    </div>
                    <div className="mt-3">
                      <div className="text-sm font-medium text-ink transition-colors group-hover:text-brand-deep">
                        {category.name}
                      </div>
                      <div className="mt-0.5 text-xs tabular-nums text-muted">
                        {category.restaurant_count} restaurants · ₹{category.min_price}–₹
                        {category.max_price}
                      </div>
                    </div>
                  </Link>
                );
              }}
            />
          </div>
        </section>

        {/* Section E — Popular Restaurants */}
        <section id="restaurants" className="scroll-mt-20 border-b border-line bg-surface">
          <div className="mx-auto max-w-6xl px-5 py-16 md:px-8 md:py-20">
            <div
              className="flex flex-col gap-5 border-b border-line pb-7 md:flex-row md:items-end md:justify-between"
              data-reveal
            >
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
                  From the directory
                </p>
                <h2
                  className="mt-2 text-3xl font-normal tracking-[-0.015em] text-ink md:text-[2.15rem]"
                  style={{ fontFamily: 'var(--font-editorial)' }}
                >
                  Popular restaurants
                </h2>
                <p className="mt-2 max-w-lg text-sm leading-relaxed text-ink-soft">
                  Verified listings from the Twiggy directory. Delivery estimates are calculated
                  once your delivery location is configured.
                </p>
              </div>
              <Link
                to="/restaurants"
                className="inline-flex shrink-0 items-center gap-1.5 text-sm font-medium text-brand-deep transition-colors hover:text-ink"
              >
                Explore all restaurants
                <ArrowRight className="size-4" strokeWidth={1.75} />
              </Link>
            </div>

            <div
              className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm"
              role="tablist"
              aria-label="Filter featured restaurants by city"
              data-reveal
            >
              {FILTER_CITIES.map((city) => {
                const active = selectedCity === city;
                return (
                  <button
                    key={city}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setSelectedCity(city)}
                    className={`border-b pb-1 transition-colors ${
                      active
                        ? 'border-ink font-medium text-ink'
                        : 'border-transparent text-muted hover:text-ink'
                    }`}
                  >
                    {city}
                  </button>
                );
              })}
            </div>

            {visibleRestaurants.length === 0 ? (
              <div className="mt-10 rounded-md border border-line bg-bg px-6 py-10 text-center">
                <p className="text-sm text-ink-soft">
                  No featured preview card for {selectedCity}. Open the full directory to browse
                  all restaurants in {selectedCity}.
                </p>
                <Link
                  to={`/restaurants?city=${encodeURIComponent(selectedCity)}`}
                  className="mt-4 inline-flex h-10 items-center rounded-md bg-brand px-5 text-sm font-medium text-surface hover:bg-brand-deep"
                >
                  Browse {selectedCity}
                </Link>
              </div>
            ) : (
              <div className="mt-8 grid gap-x-6 gap-y-9 sm:grid-cols-2 lg:grid-cols-4">
                {visibleRestaurants.map((restaurant) => {
                  const tone = COVER_TONE[restaurant.cuisine] ?? {
                    bg: '#EEF1E8',
                    fg: '#3D4B41',
                    rule: '#D5DCCF',
                  };
                  const priceBand =
                    restaurant.price_band != null ? '₹'.repeat(restaurant.price_band) : null;

                  return (
                    <Link
                      key={restaurant.id}
                      to={`/restaurants/${restaurant.id}`}
                      className="group flex flex-col"
                      data-reveal
                    >
                      <div
                        className="flex aspect-[4/3] flex-col justify-between rounded-md border border-line/80 p-4 transition-colors group-hover:border-sage"
                        style={{ backgroundColor: tone.bg }}
                        aria-hidden="true"
                      >
                        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-[0.1em]">
                          <span style={{ color: tone.fg, opacity: 0.8 }}>{restaurant.city}</span>
                          <span style={{ color: tone.fg, opacity: 0.65 }}>Menu listing</span>
                        </div>
                        <div
                          className="flex items-end justify-between border-t pt-3"
                          style={{ borderColor: tone.rule }}
                        >
                          <span
                            className="text-3xl font-normal tracking-tight"
                            style={{ color: tone.fg, fontFamily: 'var(--font-editorial)' }}
                          >
                            {formatInitials(restaurant.name)}
                          </span>
                          <span className="text-[11px] font-medium" style={{ color: tone.fg }}>
                            {restaurant.cuisine}
                          </span>
                        </div>
                      </div>

                      <div className="mt-3 flex items-baseline justify-between gap-2">
                        <h3 className="text-[15px] font-medium text-ink transition-colors group-hover:text-brand-deep">
                          {restaurant.name}
                        </h3>
                        {restaurant.rating != null && (
                          <span className="shrink-0 text-xs font-medium tabular-nums text-ink-soft">
                            {restaurant.rating.toFixed(1)}
                          </span>
                        )}
                      </div>

                      <p className="mt-0.5 text-xs text-muted">
                        {restaurant.cuisine}
                        {priceBand ? ` · ${priceBand}` : ''}
                        {` · ${restaurant.city}`}
                      </p>

                      <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-line pt-2 text-xs tabular-nums text-ink-soft">
                        <span>
                          ₹{restaurant.min_price}–₹{restaurant.max_price}
                        </span>
                        <span className="text-sage">·</span>
                        <span>{restaurant.dish_count} dishes</span>
                        {restaurant.veg_count > 0 && (
                          <>
                            <span className="text-sage">·</span>
                            <span>{restaurant.veg_count} veg</span>
                          </>
                        )}
                        {restaurant.open_hours && (
                          <>
                            <span className="text-sage">·</span>
                            <span className="text-muted">{restaurant.open_hours}</span>
                          </>
                        )}
                      </div>
                    </Link>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Section F — Personalized Food Discovery */}
        <section id="about" className="scroll-mt-20 border-b border-line bg-bg">
          <div className="mx-auto grid max-w-6xl gap-12 px-5 py-16 md:grid-cols-[0.9fr_1.1fr] md:items-start md:gap-16 md:px-8 md:py-24">
            <div className="md:sticky md:top-24" data-reveal>
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
                Personalized discovery
              </p>
              <h2
                className="mt-2 text-3xl font-normal leading-[1.15] tracking-[-0.015em] text-ink md:text-[2.15rem]"
                style={{ fontFamily: 'var(--font-editorial)' }}
              >
                Built around what you eat — and what you avoid.
              </h2>
              <figure className="mt-7">
                <div className="overflow-hidden rounded-lg border border-line bg-subtle">
                  <img
                    src="/images/ingredients-editorial.jpg"
                    alt="Yellow moong lentils, whole green cardamom, toasted sesame seeds, dried red chilies, fresh curry leaves, coriander and paneer in matte ceramic bowls on pale stone"
                    className="aspect-[4/3] w-full object-cover object-center"
                    loading="lazy"
                  />
                </div>
              </figure>
            </div>

            <div className="divide-y divide-line border-t border-line" data-reveal>
              {PERSONALIZATION_ITEMS.map((item) => (
                <div key={item.title} className="py-5">
                  <h3 className="text-[15.5px] font-medium text-ink">{item.title}</h3>
                  <p className="mt-1.5 text-sm leading-[1.68] text-ink-soft">{item.body}</p>
                </div>
              ))}

              <div id="allergen-note" className="scroll-mt-24 pt-7">
                <div className="border-l-2 border-brand pl-4">
                  <p className="text-xs font-semibold uppercase tracking-[0.1em] text-ink">
                    Note on allergen filtering
                  </p>
                  <p className="mt-1.5 text-sm leading-[1.65] text-ink-soft">
                    Twiggy filters dishes using ingredient and allergen information provided in
                    restaurant menus. Allergy safety cannot be guaranteed, and dishes with missing
                    or unknown allergen information are treated conservatively and excluded from
                    allergen-filtered results.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Section G — How Ordering Works (5 steps) */}
        <section id="how-it-works" className="scroll-mt-20 border-b border-line bg-surface">
          <div className="mx-auto max-w-6xl px-5 py-16 md:px-8 md:py-20">
            <div
              className="flex flex-col gap-5 md:flex-row md:items-end md:justify-between"
              data-reveal
            >
              <div className="max-w-xl">
                <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
                  How ordering works
                </p>
                <h2
                  className="mt-2 text-3xl font-normal tracking-[-0.015em] text-ink md:text-[2.15rem]"
                  style={{ fontFamily: 'var(--font-editorial)' }}
                >
                  Ordering that understands your preferences.
                </h2>
              </div>
              <Link
                to="/genie"
                className="inline-flex h-10 shrink-0 items-center gap-2 rounded-md border border-line bg-bg px-4 text-sm font-medium text-ink transition-colors hover:border-sage hover:bg-subtle"
              >
                Open Genie ordering
                <ArrowRight className="size-4" strokeWidth={1.75} />
              </Link>
            </div>

            <ol className="mt-10 divide-y divide-line border-y border-line">
              {ORDERING_STEPS.map((step) => (
                <li
                  key={step.number}
                  className="grid gap-2 py-5 md:grid-cols-[64px_260px_1fr] md:items-baseline md:gap-6"
                  data-reveal
                >
                  <span className="text-xs font-medium tabular-nums tracking-[0.08em] text-brand">
                    {step.number}
                  </span>
                  <h3 className="text-[15.5px] font-medium text-ink">{step.title}</h3>
                  <p className="text-sm leading-relaxed text-ink-soft">{step.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Section H — Trust and Order Control */}
        <section className="border-b border-line bg-bg">
          <div className="mx-auto max-w-6xl px-5 py-16 md:px-8 md:py-20">
            <div className="max-w-xl" data-reveal>
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
                Trust &amp; order control
              </p>
              <h2
                className="mt-2 text-3xl font-normal tracking-[-0.015em] text-ink md:text-[2.15rem]"
                style={{ fontFamily: 'var(--font-editorial)' }}
              >
                Safeguards built into checkout.
              </h2>
            </div>

            <div className="mt-10 grid gap-x-10 gap-y-7 border-t border-line pt-9 sm:grid-cols-2 lg:grid-cols-3">
              {TRUST_POINTS.map((point) => (
                <div key={point.title} className="space-y-1.5" data-reveal>
                  <h3 className="text-[15px] font-medium text-ink">{point.title}</h3>
                  <p className="text-sm leading-[1.65] text-ink-soft">{point.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Section I — Final CTA */}
        <section className="bg-surface">
          <div className="mx-auto max-w-6xl px-5 py-16 md:px-8 md:py-20" data-reveal>
            <div className="flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
              <div className="max-w-xl">
                <h2
                  className="text-3xl font-normal tracking-[-0.015em] text-ink md:text-[2.5rem]"
                  style={{ fontFamily: 'var(--font-editorial)' }}
                >
                  Something delicious is closer than you think.
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-ink-soft md:text-[15px]">
                  Find restaurants, discover dishes and order on your terms.
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-4">
                <Link
                  to="/restaurants"
                  className="inline-flex h-11 items-center gap-2 rounded-md bg-brand px-6 text-sm font-medium text-surface transition-colors hover:bg-brand-deep"
                >
                  Explore restaurants
                  <ArrowRight className="size-4" strokeWidth={1.75} />
                </Link>
                <Link
                  to="/signup"
                  className="inline-flex h-11 items-center rounded-md border border-line bg-surface px-5 text-sm font-medium text-ink transition-colors hover:bg-subtle"
                >
                  Start ordering
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Section J — Professional Footer */}
      <footer className="border-t border-line bg-bg">
        <div className="mx-auto max-w-6xl px-5 py-12 md:px-8 md:py-14">
          <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr_1fr]">
            <div className="max-w-xs space-y-3">
              <Logo height={28} />
              <p className="text-sm leading-relaxed text-muted">
                Restaurant discovery and food ordering built around your preferences, dietary needs
                and budget.
              </p>
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-[0.1em] text-ink">
                Discover
              </h3>
              <ul className="mt-3.5 space-y-2.5 text-sm text-ink-soft">
                <li>
                  <a href="#categories" className="transition-colors hover:text-ink">
                    Explore cuisines
                  </a>
                </li>
                <li>
                  <Link to="/restaurants" className="transition-colors hover:text-ink">
                    All restaurants
                  </Link>
                </li>
                <li>
                  <a href="#how-it-works" className="transition-colors hover:text-ink">
                    How it works
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-[0.1em] text-ink">
                Account
              </h3>
              <ul className="mt-3.5 space-y-2.5 text-sm text-ink-soft">
                <li>
                  <Link to="/login" className="transition-colors hover:text-ink">
                    Login
                  </Link>
                </li>
                <li>
                  <Link to="/signup" className="transition-colors hover:text-ink">
                    Start ordering
                  </Link>
                </li>
                <li>
                  <Link to="/orders" className="transition-colors hover:text-ink">
                    Your orders
                  </Link>
                </li>
              </ul>
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-[0.1em] text-ink">
                Information
              </h3>
              <ul className="mt-3.5 space-y-2.5 text-sm text-ink-soft">
                <li>
                  <a href="#allergen-note" className="transition-colors hover:text-ink">
                    Allergen information
                  </a>
                </li>
                <li>
                  <Link to="/profile" className="transition-colors hover:text-ink">
                    Dietary preferences
                  </Link>
                </li>
                <li>
                  <Link to="/genie" className="transition-colors hover:text-ink">
                    Order assistant
                  </Link>
                </li>
              </ul>
            </div>
          </div>

          <div className="mt-12 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-6 text-xs text-muted">
            <span>© {new Date().getFullYear()} Twiggy Genie</span>
            <span>Bengaluru · Mumbai · Delhi · Hyderabad · Pune · Chennai</span>
          </div>
        </div>
      </footer>
    </div>
  );
}

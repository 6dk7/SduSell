import { api } from '../lib/api.js';
import { Artwork } from '../components/Artwork.jsx';
import { CitySelect, Field } from '../components/Field.jsx';
import { ListingCard } from '../components/ListingCard.jsx';
import { EmptyState, PageError } from '../components/States.jsx';
import { useSession } from '../context/Session.jsx';
import { useLocale } from '../i18n/index.jsx';
import { useFetch, useTitle } from '../lib/hooks.js';
import { FILTER_KEYS, filtersToHash, navigate, readFilters, useRoute } from '../lib/router.js';

function Hero() {
  const { t } = useLocale();
  return (
    <section className="home-hero" aria-labelledby="hero-heading">
      <div className="hero-copy">
        <span className="eyebrow">{t('The SDU student community')}</span>
        <h1 id="hero-heading">{t('Your campus.')}<br /><em>{t('Your next find.')}</em></h1>
        <p className="hero-description">{t('From your first textbook to your next upgrade. Buy, sell and find something good around SDU.')}</p>
        <div className="hero-actions">
          <a className="btn btn-primary" href="#/finder">{t('Ask AI Finder')}<span aria-hidden="true">✦</span></a>
          <a className="btn btn-quiet" href="#/discover">{t('Explore finds')}<span aria-hidden="true">↗</span></a>
          <a className="btn btn-quiet" href="#/sell">{t('Sell something')}</a>
        </div>
        <p className="hero-note">{t('SDU spirit. Student-to-student.')}</p>
      </div>
      <div className="hero-visual" aria-hidden="true">
        <div className="hero-tile hero-tile-laptop"><Artwork type="Electronics" /><span className="hero-tile-label">{t('Upgrade your everyday')}</span></div>
        <div className="hero-tile hero-tile-audio"><Artwork type="Audio" /><span className="hero-tile-label">{t('Find your next favourite')}</span></div>
        <div className="hero-tile hero-tile-books"><Artwork type="Books & Study" /><span className="hero-tile-label">{t('Pass it on')}</span></div>
        <span className="hero-sticker">{t('Campus life.')}<br />{t('Second stories.')}</span>
      </div>
    </section>
  );
}

function Filters({ f }) {
  const { meta } = useSession();
  const { t } = useLocale();
  // Uncontrolled inputs; the form is re-keyed whenever the URL filters change.
  const apply = (form) => {
    const d = Object.fromEntries(new FormData(form));
    navigate(filtersToHash({ ...f, city: d.city, min: d.min, max: d.max, condition: d.condition, sort: d.sort }));
  };
  const onNumberBlur = (e) => {
    if (e.target.value !== (f[e.target.name] || '')) apply(e.currentTarget.form);
  };
  const sorts = [['', 'Newest first'], ['price_asc', 'Price, low to high'], ['price_desc', 'Price, high to low'], ['popular', 'Most viewed']];
  return (
    <details className="filters" open={window.matchMedia('(min-width: 900px)').matches}>
      <summary>{t('Filters')}</summary>
      <form className="filters-form" key={FILTER_KEYS.map((k) => f[k]).join('|')}
        onSubmit={(e) => { e.preventDefault(); apply(e.currentTarget); }}>
        <Field label="City">
          <CitySelect cities={meta.cities} blankLabel="All of Kazakhstan" defaultValue={f.city} onChange={(e) => apply(e.currentTarget.form)} />
        </Field>
        <div className="field-row">
          <Field label="Price from"><input name="min" type="number" min="0" inputMode="numeric" placeholder="0" defaultValue={f.min} onBlur={onNumberBlur} /></Field>
          <Field label="Price to"><input name="max" type="number" min="0" inputMode="numeric" placeholder={t('Any')} defaultValue={f.max} onBlur={onNumberBlur} /></Field>
        </div>
        <Field label="Condition">
          <select name="condition" defaultValue={f.condition} onChange={(e) => apply(e.currentTarget.form)}>
            <option value="">{t('New and used')}</option>
            <option value="new">{t('New')}</option>
            <option value="used">{t('Used')}</option>
          </select>
        </Field>
        <Field label="Sort by">
          <select name="sort" defaultValue={f.sort} onChange={(e) => apply(e.currentTarget.form)}>
            {sorts.map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
          </select>
        </Field>
        <div className="filters-actions">
          <button className="btn btn-primary" type="submit">{t('Apply filters')}</button>
          <a className="btn btn-quiet" href={filtersToHash({ q: f.q })}>{t('Clear filters')}</a>
        </div>
      </form>
    </details>
  );
}

export default function Home() {
  const { params } = useRoute();
  const { user, meta } = useSession();
  const { t, listingCount, pageSummary } = useLocale();
  const f = readFilters(params);
  const isBrowse = FILTER_KEYS.every((k) => !f[k]) && f.page === 1;
  const query = new URLSearchParams({ limit: 24, page: f.page });
  for (const k of FILTER_KEYS) if (f[k]) query.set(k, f[k]);
  const qs = query.toString();

  useTitle(f.q ? `${f.q} - SduSell` : 'SduSell - buy and sell in Kazakhstan');
  const { data, error, loading, reload } = useFetch(() => api(`/listings?${qs}`), [qs, user?.id]);

  if (error) return <PageError error={error} onRetry={reload} />;
  if (!data) return null;

  let heading = 'Fresh listings';
  if (f.q) heading = `Results for “${f.q}”`;
  else if (f.seller) heading = 'Listings from this seller';
  else if (f.category) heading = f.category;
  heading = t(heading);
  const Heading = isBrowse ? 'h2' : 'h1';

  return (
    <div className={`page home-page${loading ? ' is-loading' : ''}`}>
      {isBrowse && <Hero />}
      <div className="market-section-label"><h2>Find your thing</h2><span>{t('A little bit of everything.')}</span></div>
      <nav className="chips" aria-label={t('Categories')}>
        <a className="chip" href={filtersToHash({ ...f, category: '' })} aria-current={String(!f.category)}>{t('All')}</a>
        {meta.categories.map((c) => (
          <a key={c} className="chip" href={filtersToHash({ ...f, category: c })} aria-current={String(f.category === c)}>
            <Artwork type={c} className="category-icon" />{t(c)}
          </a>
        ))}
      </nav>
      <div className="home-layout">
        <Filters f={f} />
        <section className="results" aria-labelledby="results-h">
          <div className="results-head">
            <Heading id="results-h">{heading}</Heading>
            <p className="muted">{listingCount(data.total)}</p>
          </div>
          {data.items.length ? (
            <div className="grid">{data.items.map((l) => <ListingCard key={l.id} listing={l} />)}</div>
          ) : (
            <EmptyState title="Nothing matches yet" text="Try a different word, remove a filter, or post the first listing yourself.">
              <a className="btn btn-quiet" href="#/">{t('Show all listings')}</a>
            </EmptyState>
          )}
          {data.pages > 1 && (
            <nav className="pager" aria-label={t('Pages')}>
              {f.page > 1 ? <a className="btn btn-quiet" href={filtersToHash(f, f.page - 1)}>{t('Previous')}</a> : <span />}
              <span className="muted">{pageSummary(data.page, data.pages)}</span>
              {f.page < data.pages ? <a className="btn btn-quiet" href={filtersToHash(f, f.page + 1)}>{t('Next')}</a> : <span />}
            </nav>
          )}
        </section>
      </div>
    </div>
  );
}

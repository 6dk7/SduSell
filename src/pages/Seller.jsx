import { useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { useFetch, useTitle } from '../lib/hooks.js';
import { memberSince } from '../lib/format.js';
import { EmptyState } from '../components/States.jsx';

export default function Seller({ id }) {
  const [page, setPage] = useState(1);
  const heading = useRef(null);
  const { data, error, loading, reload } = useFetch(() => api(`/users/${id}/reviews?page=${page}`), [id, page]);
  useTitle(data ? `${data.seller.name} · Seller reviews - SduSell` : 'Seller reviews - SduSell');

  if (error) return <div className="page narrow"><EmptyState title={error.status === 404 ? 'Seller not found' : 'Could not load reviews'} text={error.message}>
    {error.status !== 404 && <button className="btn btn-primary" type="button" onClick={reload}>Try again</button>}
    <a className="btn btn-quiet" href="#/">Back to listings</a>
  </EmptyState></div>;
  if (!data) return <div className="page narrow"><p role="status">Loading seller reviews…</p></div>;

  const { seller, summary, items } = data;
  const changePage = (next) => { setPage(next); heading.current?.focus(); };
  return <div className="page narrow seller-page">
    <a className="seller-back" href="#/">← Marketplace</a>
    <header className="seller-heading">
      {seller.avatar_url ? <img className="profile-avatar" src={seller.avatar_url} alt="" /> : <span className="profile-avatar profile-avatar-fallback" aria-hidden="true">{seller.name.trim().charAt(0).toUpperCase()}</span>}
      <div><p className="eyebrow">SELLER REVIEWS</p><h1 className="page-title">{seller.name}</h1><p className="muted">{seller.city ? `${seller.city} · ` : ''}Member since {memberSince(seller.created_at)}</p></div>
    </header>
    <section className="reputation-summary" aria-labelledby="rating-heading">
      <div className="reputation-score"><h2 id="rating-heading">Buyer rating</h2><p><strong>{summary.count ? Number(summary.average_rating).toFixed(1) : '—'}</strong><span>/ 5</span></p><span>{summary.count} {summary.count === 1 ? 'review' : 'reviews'}</span></div>
      <div className="rating-breakdown">{[5, 4, 3, 2, 1].map((stars) => <div key={stars} className="rating-breakdown-row" aria-label={`${stars} stars: ${summary.rating_counts[stars]} reviews`}>
        <span aria-hidden="true">{stars} <span className="rating-star">★</span></span>
        <span className="rating-track" aria-hidden="true"><span style={{ width: `${summary.count ? summary.rating_counts[stars] / summary.count * 100 : 0}%` }} /></span>
        <span aria-hidden="true">{summary.rating_counts[stars]}</span>
      </div>)}</div>
    </section>
    <p className="review-trust-note"><span aria-hidden="true">✓</span> Reviews come from the selected buyer after the seller confirms a completed deal. Payments happen outside SduSell.</p>
    <div className="results-head"><h2 ref={heading} tabIndex={-1}>What buyers say</h2><a href={`#/?seller=${seller.id}`}>View listings →</a></div>
    {items.length ? <ul className={`review-list${loading ? ' is-loading' : ''}`} aria-busy={loading}>{items.map((review) => <li key={review.id} className="review-card">
      <div className="review-card-heading"><div className="review-author">
        {review.reviewer.avatar_url ? <img className="avatar" src={review.reviewer.avatar_url} alt="" loading="lazy" /> : <span className="avatar" aria-hidden="true">{review.reviewer.name.trim().charAt(0).toUpperCase()}</span>}
        <div><strong>{review.reviewer.name}</strong><p className="muted">Seller-confirmed deal</p></div>
      </div><div className="review-card-meta"><span className="review-stars" aria-label={`${review.rating} out of 5 stars`}><span aria-hidden="true">{'★'.repeat(review.rating)}<span className="empty-stars">{'★'.repeat(5 - review.rating)}</span></span></span><time dateTime={review.created_at.replace(' ', 'T') + 'Z'}>{new Date(review.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</time></div></div>
      <p className="review-body">{review.body}</p><p className="review-item-title">About: {review.listing_title}</p>
    </li>)}</ul> : <div className="reviews-empty"><span className="rating-star" aria-hidden="true">☆</span><h3>No reviews yet</h3><p>After a deal, the seller selects the buyer in Messages. That buyer can leave the first review.</p></div>}
    {(page > 1 || data.has_more) && <nav className="reviews-pagination" aria-label="Review pages">
      <button className="btn btn-quiet" type="button" disabled={page === 1 || loading} onClick={() => changePage(page - 1)}>← Previous</button><span>Page {page}</span><button className="btn btn-quiet" type="button" disabled={!data.has_more || loading} onClick={() => changePage(page + 1)}>Next →</button>
    </nav>}
  </div>;
}

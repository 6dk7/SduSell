import { api } from '../lib/api.js';
import { useFetch } from '../lib/hooks.js';

export function SellerRating({ sellerId, average, count = 0 }) {
  return <a className="seller-rating" href={`#/seller/${sellerId}`}>
    <span className="rating-star" aria-hidden="true">★</span>
    {count ? <><strong>{Number(average).toFixed(1)}</strong><span>· {count} {count === 1 ? 'review' : 'reviews'}</span></> : <span>No reviews yet</span>}
  </a>;
}

export function ProfileReputation({ userId }) {
  const { data, error, reload } = useFetch(() => api(`/users/${userId}/reviews`), [userId]);
  return <section className="profile-card" aria-labelledby="reputation-heading">
    <h2 id="reputation-heading">Your seller reputation</h2>
    <p className="muted">Feedback from buyers after deals you confirm in Messages.</p>
    {data && <SellerRating sellerId={userId} average={data.summary.average_rating} count={data.summary.count} />}
    {error && <p className="form-error" role="alert">{error.message} <button className="link-btn" type="button" onClick={reload}>Retry</button></p>}
    {!data && !error && <p className="muted" role="status">Loading reputation…</p>}
    <a href={`#/seller/${userId}`}>View your public reviews →</a>
  </section>;
}

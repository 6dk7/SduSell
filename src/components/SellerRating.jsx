import { api } from '../lib/api.js';
import { useFetch } from '../lib/hooks.js';
import { useLocale } from '../i18n/index.jsx';

const reviewWord = (locale, n) => locale === 'ru'
  ? { one: 'отзыв', few: 'отзыва', many: 'отзывов', other: 'отзыва' }[new Intl.PluralRules('ru').select(n)]
  : locale === 'kk' ? 'пікір' : n === 1 ? 'review' : 'reviews';
export const reviewCount = (locale, n) => `${n} ${reviewWord(locale, n)}`;

export function SellerRating({ sellerId, average, count = 0 }) {
  const { t, locale } = useLocale();
  return <a className="seller-rating" href={`#/seller/${sellerId}`}>
    <span className="rating-star" aria-hidden="true">★</span>
    {count ? <><strong>{Number(average).toFixed(1)}</strong><span>· {reviewCount(locale, count)}</span></> : <span>{t('No reviews yet')}</span>}
  </a>;
}

export function ProfileReputation({ userId }) {
  const { t } = useLocale();
  const { data, error, reload } = useFetch(() => api(`/users/${userId}/reviews`), [userId]);
  return <section className="profile-card" aria-labelledby="reputation-heading">
    <h2 id="reputation-heading">{t('Your seller reputation')}</h2>
    <p className="muted">{t('Feedback from buyers after deals you confirm in Messages.')}</p>
    {data && <SellerRating sellerId={userId} average={data.summary.average_rating} count={data.summary.count} />}
    {error && <p className="form-error" role="alert">{t(error.message)} <button className="link-btn" type="button" onClick={reload}>{t('Retry')}</button></p>}
    {!data && !error && <p className="muted" role="status">{t('Loading reputation…')}</p>}
    <a href={`#/seller/${userId}`}>{t('View your public reviews')} →</a>
  </section>;
}

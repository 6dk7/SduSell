import { useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { useUI } from '../context/UI.jsx';
import { useLocale } from '../i18n/index.jsx';

function ReviewForm({ conversation, onUpdated, onCancel }) {
  const [rating, setRating] = useState(0);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const { toast } = useUI();
  const { t } = useLocale();
  const submit = async (event) => {
    event.preventDefault();
    if (pending.current) return;
    if (!rating) { setError(t('Choose a rating from 1 to 5 stars.')); return; }
    if (Array.from(body.trim()).length < 10) { setError(t('Please write at least 10 characters about your experience.')); return; }
    pending.current = true; setBusy(true); setError('');
    try {
      const result = await api(`/conversations/${conversation.id}/review`, { method: 'POST', body: { rating, body: body.trim() } });
      onUpdated(result.conversation);
      toast('Review published. Thank you!');
    } catch (ex) { setError(t(ex.message)); }
    finally { pending.current = false; setBusy(false); }
  };
  return <form className="review-form" onSubmit={submit}>
    <h3>{t('How was your experience?')}</h3><p className="muted">{t(`Your review of ${conversation.other_user.name} will be public. One review per completed deal.`)}</p>
    <fieldset className="star-picker" disabled={busy}><legend>{t('Your rating')}</legend><div>{[1, 2, 3, 4, 5].map((value) => <label key={value} className={value <= rating ? 'is-selected' : ''}>
      <input type="radio" name="seller-rating" value={value} checked={rating === value} onChange={() => setRating(value)} aria-label={`${value} ★`} /><span aria-hidden="true">★</span>
    </label>)}</div><p>{rating ? `${rating} / 5 ★` : t('Select a rating')}</p></fieldset>
    <label htmlFor="review-body">{t('Your review')}</label><textarea id="review-body" rows={4} minLength={10} required placeholder={t('Was the item as described? How did the handover go?')} value={body} disabled={busy} onChange={(event) => setBody(Array.from(event.target.value).slice(0, 1000).join(''))} />
    <p className="hint">{Array.from(body.trim()).length}/1000 · {t('Minimum 10 characters. Reviews cannot be edited after publishing.')}</p>
    <div className="review-form-footer"><button className="btn btn-quiet" type="button" disabled={busy} onClick={onCancel}>{t('Cancel')}</button><button className="btn btn-primary" type="submit" disabled={busy}>{t(busy ? 'Publishing…' : 'Publish review')}</button></div>
    {error && <p className="form-error" role="alert">{error}</p>}
  </form>;
}

export default function DealReview({ conversation, onUpdated }) {
  const { confirmAction, toast, openDialog, closeDialog } = useUI();
  const { t } = useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const c = conversation;
  const complete = async () => {
    if (pending.current) return;
    pending.current = true;
    try {
      const confirmed = await confirmAction({ title: 'Confirm this completed sale?', text: `Confirm only after handing “${c.listing_title}” to ${c.other_user.name}. The listing will be sold, and only this buyer can review you. This cannot be reassigned or reopened.`, confirmLabel: 'Confirm completed sale' });
      if (!confirmed) return;
      setBusy(true); setError('');
      const result = await api(`/conversations/${c.id}/complete`, { method: 'POST' });
      onUpdated(result.conversation); toast('Sale confirmed. Your buyer can now leave a review.');
    } catch (ex) { setError(t(ex.message)); }
    finally { pending.current = false; setBusy(false); }
  };
  if (c.sale) return <section className="deal-panel" aria-label={t('Completed deal and review')}>
    <div className="deal-panel-heading"><div><p className="deal-label">✓ {t('COMPLETED DEAL')}</p><p>{c.role === 'buyer' ? t('The seller confirmed this sale with you.') : t(`You confirmed this sale with ${c.other_user.name}.`)}</p></div><a href={`#/seller/${c.seller_id}`}>{t('Seller reviews')} ↗</a></div>
    {c.sale.review ? <div className="published-review"><p className="review-stars" aria-label={`${c.sale.review.rating} / 5 ★`}><span aria-hidden="true">{'★'.repeat(c.sale.review.rating)}<span className="empty-stars">{'★'.repeat(5 - c.sale.review.rating)}</span></span><strong> {t('Buyer review')}</strong></p><p className="review-body">{c.sale.review.body}</p><p className="hint">{t('Published on the seller’s public profile.')}</p></div>
      : c.can_review ? <button className="btn btn-primary" type="button" onClick={() => openDialog(<div className="dialog-body"><ReviewForm conversation={c} onCancel={closeDialog} onUpdated={(next) => { onUpdated(next); closeDialog(); }} /></div>)}>{t('Leave a review')}</button>
        : <p className="muted">{t('Waiting for the buyer’s review. Sellers cannot write or change a buyer’s review.')}</p>}
  </section>;
  if (c.role !== 'seller') return null;
  if (c.sale_unavailable_reason === 'completed_elsewhere') return <section className="deal-panel"><p className="muted">{t('This item was sold to another buyer. Reviews are available only in that buyer’s conversation.')}</p></section>;
  if (c.sale_unavailable_reason === 'listing_removed') return null;
  return <section className="deal-panel" aria-label={t('Complete this sale')}>
    <div className="deal-panel-heading"><div><h3>{t(`Sold to ${c.other_user.name}?`)}</h3><p className="muted">{t('After the handover, confirm the buyer to enable their review.')}</p></div><button className="btn btn-quiet" type="button" disabled={busy || !c.can_complete_sale} onClick={complete}>{t(busy ? 'Confirming…' : 'Confirm sale to this buyer')}</button></div>
    {!c.can_complete_sale && <p className="hint">{t('Both of you need to send a message before you can confirm a sale.')}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}

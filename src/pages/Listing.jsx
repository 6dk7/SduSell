import { useState } from 'react';
import { api } from '../lib/api.js';
import { Placeholder } from '../components/Artwork.jsx';
import { FavToggle } from '../components/FavToggle.jsx';
import { PageError } from '../components/States.jsx';
import { useSession } from '../context/Session.jsx';
import { useUI } from '../context/UI.jsx';
import { prettyPhone, whatsappLink } from '../lib/format.js';
import { useLocale } from '../i18n/index.jsx';
import { useFetch, useTitle } from '../lib/hooks.js';
import { deleteListing, toggleSold } from '../lib/listingActions.js';
import { navigate } from '../lib/router.js';
import { useOpenAuth } from '../components/AuthDialog.jsx';
import { MessageIcon } from '../components/MessageIcon.jsx';
import { useChat } from '../context/Chat.jsx';
import { SellerRating } from '../components/SellerRating.jsx';

function Gallery({ l }) {
  const { t } = useLocale();
  const [i, setI] = useState(0);
  return (
    <div className="gallery">
      <div className="gallery-stage">
        {l.images.length
          ? <img src={l.images[i]} alt={t(`${l.title}, photo ${i + 1} of ${l.images.length}`)} />
          : <Placeholder category={l.category} />}
        {l.status === 'sold' && <span className="badge badge-sold badge-lg">{t('Sold')}</span>}
      </div>
      <div className="gallery-thumbs">
        {l.images.length > 1 && l.images.map((src, j) => (
          <button key={src + j} className="thumb" type="button" aria-label={t(`Show photo ${j + 1}`)}
            aria-current={String(j === i)} onClick={() => setI(j)}>
            <img src={src} alt="" />
          </button>
        ))}
      </div>
    </div>
  );
}

function Contact({ l, isOwner, reload }) {
  const { toast, confirmAction } = useUI();
  const { user } = useSession();
  const { refresh } = useChat();
  const { t } = useLocale();
  const openAuth = useOpenAuth();
  const [revealed, setRevealed] = useState(false);
  const [starting, setStarting] = useState(false);
  const startChat = async () => {
    if (!user) return openAuth('login', 'Log in to message the seller');
    setStarting(true);
    try {
      const { conversation } = await api('/conversations', { method: 'POST', body: { listing_id: l.id } });
      refresh();
      navigate(`#/messages/${conversation.id}`);
    } catch (error) { toast(error.message); }
    finally { setStarting(false); }
  };

  if (isOwner) {
    return (
      <div className="contact">
        <p className="muted">{t(l.status === 'sold' ? 'This listing is marked as sold.' : 'This is your listing. Buyers see your phone number after they ask for it.')}</p>
        <div className="owner-actions">
          <a className="btn btn-primary" href={`#/edit/${l.id}`}>{t('Edit listing')}</a>
          {!l.sale_completed && <button className="btn btn-quiet" type="button" onClick={async () => { if (await toggleSold(l, { toast })) reload(); }}>
            {t(l.status === 'sold' ? 'Mark as available' : 'Mark as sold')}
          </button>}
          <button className="btn btn-danger-quiet" type="button" onClick={async () => { if (await deleteListing(l, { toast, confirmAction })) navigate('#/me'); }}>{t('Delete')}</button>
        </div>
        {l.sale_completed ? <p className="hint">{t('Sale confirmed in Messages. This listing cannot be reopened; the buyer can leave a review.')}</p> : <p className="hint">{t('Sold to someone you met here? Confirm the buyer in Messages to enable their review.')}</p>}
      </div>
    );
  }
  if (l.status === 'sold') return <div className="contact"><p className="muted">{t('This item has been sold.')}</p></div>;
  if (l.status === 'reserved') return <div className="contact"><p className="muted">{t('This item is reserved. Existing conversations are available in Messages.')}</p></div>;
  return (
    <div className="contact">
      <button className="btn btn-primary btn-block" type="button" disabled={starting} onClick={startChat}><MessageIcon />{t(starting ? 'Opening chat…' : 'Message seller')}</button>
      {l.seller.phone && <>
        {revealed
          ? <a className="btn btn-quiet btn-block phone" href={`tel:${l.seller.phone}`}>{prettyPhone(l.seller.phone)}</a>
          : <button className="btn btn-quiet btn-block" type="button" onClick={() => setRevealed(true)}>{t('Show phone number')}</button>}
        <a className="btn btn-quiet btn-block" href={whatsappLink(l.seller.phone, l.title)} target="_blank" rel="noopener">{t('Write on WhatsApp')}</a>
      </>}
    </div>
  );
}

export default function Listing({ id }) {
  const { user } = useSession();
  const { t, money, timeAgo, memberSince, viewCount, activeListingCount } = useLocale();
  const { data: l, error, reload } = useFetch(() => api(`/listings/${id}`), [id, user?.id]);
  useTitle(l ? `${l.title} - SduSell` : 'SduSell');

  if (error) return <PageError error={error} onRetry={reload} />;
  if (!l) return null;
  const isOwner = !!user && user.id === l.user_id;

  return (
    <div className="page">
      <nav className="crumbs" aria-label={t('Breadcrumb')}>
        <a href="#/">{t('All listings')}</a><span aria-hidden="true">/</span>
        <a href={`#/?category=${encodeURIComponent(l.category)}`}>{t(l.category)}</a>
      </nav>
      <div className="detail">
        <Gallery key={l.id} l={l} />
        <section className="desc">
          <h2>{t('Description')}</h2>
          {l.description ? <p className="desc-text">{l.description}</p> : <p className="muted">{t('The seller did not add a description.')}</p>}
        </section>
        <aside className="panel">
          <p className="price price-lg">{money(l.price)}</p>
          <h1 className="listing-title">{l.title}</h1>
          <ul className="tags">
            <li>{t(l.condition === 'new' ? 'New' : 'Used')}</li>
            {l.negotiable ? <li>{t('Negotiable')}</li> : null}
            <li>{t(l.category)}</li>
          </ul>
          <p className="muted">{`${t(l.city)}. ${t('Posted')} ${timeAgo(l.created_at)}. ${viewCount(l.views)}.`}</p>
          <Contact l={l} isOwner={isOwner} reload={reload} />
          {isOwner ? null : <FavToggle listing={l} labelled />}
          <div className="seller">
            {l.seller.avatar_url ? <img className="avatar avatar-lg" src={l.seller.avatar_url} alt="" /> : <span className="avatar avatar-lg">{l.seller.name.trim().charAt(0).toUpperCase()}</span>}
            <div>
              <p className="seller-name">{l.seller.name}</p>
              <SellerRating sellerId={l.seller.id} average={l.seller.average_rating} count={l.seller.review_count} />
              <p className="muted">{`${t('On SduSell since')} ${memberSince(l.seller.created_at)}`}</p>
              <a href={`#/?seller=${l.seller.id}`}>{activeListingCount(l.seller.active_listings)}</a>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

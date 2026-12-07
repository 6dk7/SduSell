import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { useLocale } from '../i18n/index.jsx';
import { useTitle } from '../lib/hooks.js';
import { useSession } from '../context/Session.jsx';
import { useChat } from '../context/Chat.jsx';
import { useOpenAuth } from '../components/AuthDialog.jsx';
import { EmptyState } from '../components/States.jsx';
import { MessageIcon } from '../components/MessageIcon.jsx';
import DealReview from '../components/DealReview.jsx';

function Avatar({ name }) {
  return <span className="avatar chat-avatar" aria-hidden="true">{name.trim().charAt(0).toUpperCase()}</span>;
}

function Inbox({ selected }) {
  const { items, loading, error, refresh } = useChat();
  const { t, timeAgo } = useLocale();
  return <aside className="chat-inbox" aria-label={t('Conversations')}>
    <div className="chat-inbox-heading"><h2>{t('Your conversations')}</h2><span>{items.length}</span></div>
    {error && <div className="chat-notice" role="status">{t('Could not update conversations.')} <button type="button" className="link-btn" onClick={refresh}>{t('Retry')}</button></div>}
    {loading && !items.length && <p className="chat-inbox-note" role="status">{t('Loading conversations…')}</p>}
    {!loading && !items.length && <div className="chat-inbox-note"><MessageIcon /><h3>{t('Your next conversation starts with a find.')}</h3><p>{t('Open a listing and choose “Message seller”.')}</p><a href="#/">{t('Explore listings')} →</a></div>}
    <ul className="chat-threads">{items.map((c) => <li key={c.id}>
      <a className={`chat-thread${selected === c.id ? ' is-selected' : ''}`} href={`#/messages/${c.id}`} aria-current={selected === c.id ? 'page' : undefined}>
        <Avatar name={c.other_user.name} />
        <div className="chat-thread-copy">
          <div className="chat-thread-top"><strong>{c.other_user.name}</strong><time>{timeAgo(c.updated_at)}</time></div>
          <p className="chat-thread-listing">{c.listing_title}</p>
          <p className="chat-thread-preview">{c.last_message ? c.last_message.body : t('Say hello to get started')}</p>
        </div>
        {c.unread_count > 0 && <span className="unread-badge" aria-label={`${c.unread_count} ${t('unread messages')}`}>{c.unread_count > 99 ? '99+' : c.unread_count}</span>}
      </a>
    </li>)}</ul>
  </aside>;
}

const mergeMessages = (previous, incoming) => [...new Map([...previous, ...incoming].map((m) => [m.id, m])).values()].sort((a, b) => a.id - b.id);
const dateOf = (value) => new Date(value.replace(' ', 'T') + 'Z');

function Conversation({ id, user }) {
  const { refresh } = useChat();
  const { t, money, formatDate, tag } = useLocale();
  const [conversation, setConversation] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [olderBusy, setOlderBusy] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [atBottom, setAtBottom] = useState(true);
  const [readTick, setReadTick] = useState(0);
  const list = useRef(null);
  const textarea = useRef(null);
  const latest = useRef(0);
  const readThrough = useRef(0);
  const reading = useRef(false);
  const bottom = useRef(true);
  const preserveScroll = useRef(null);
  const retryMessage = useRef(null);
  const reload = useRef(() => {});
  const alive = useRef(false);
  const sendBusy = useRef(false);

  useEffect(() => {
    alive.current = true;
    let disposed = false;
    let pending = false;
    const poll = async () => {
      if (disposed || pending || document.visibilityState === 'hidden') return;
      pending = true;
      try {
        const cursor = latest.current;
        const [detail, batch] = await Promise.all([
          api(`/conversations/${id}`),
          api(`/conversations/${id}/messages${cursor ? `?after=${cursor}` : ''}`),
        ]);
        let incoming = batch.items;
        // Catch up in order after a suspended tab, even if >100 messages arrived.
        let more = !!cursor && batch.has_more;
        while (more && !disposed) {
          const lastId = incoming.at(-1)?.id;
          if (!lastId) break;
          const next = await api(`/conversations/${id}/messages?after=${lastId}`);
          incoming = incoming.concat(next.items);
          more = next.has_more && next.items.length > 0;
        }
        if (disposed) return;
        setConversation(detail.conversation);
        if (!cursor) setHasOlder(batch.has_more);
        if (incoming.length) {
          latest.current = Math.max(latest.current, incoming.at(-1).id);
          setMessages((previous) => mergeMessages(previous, incoming));
        }
        setError(null);
        setLoading(false);
        setReadTick((tick) => tick + 1);
      } catch (ex) {
        if (!disposed) { setError(ex); setLoading(false); }
      } finally { pending = false; }
    };
    reload.current = poll;
    poll();
    const timer = setInterval(poll, 3000);
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('focus', poll);
    return () => {
      disposed = true;
      alive.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('focus', poll);
    };
  }, [id]);

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    if (preserveScroll.current) {
      const { height, top } = preserveScroll.current;
      el.scrollTop = top + el.scrollHeight - height;
      preserveScroll.current = null;
    } else if (bottom.current) el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

  useEffect(() => {
    // An outgoing acknowledgement may be newer than unseen incoming messages.
    // Only mark through the cursor actually fetched and rendered by the poll.
    const last = Math.min(messages.at(-1)?.id || 0, latest.current);
    if (!last || !atBottom || document.visibilityState === 'hidden' || reading.current || last <= readThrough.current) return;
    reading.current = true;
    api(`/conversations/${id}/read`, { method: 'POST', body: { message_id: last } }).then(() => {
      if (alive.current) { readThrough.current = Math.max(readThrough.current, last); refresh(); }
    }).catch(() => { /* The next poll retries an unacknowledged read. */ }).finally(() => {
      reading.current = false;
    });
  }, [id, messages, atBottom, readTick, refresh]);

  const loadOlder = async () => {
    if (olderBusy || !messages.length) return;
    setOlderBusy(true);
    try {
      const data = await api(`/conversations/${id}/messages?before=${messages[0].id}`);
      if (!alive.current) return;
      if (list.current) preserveScroll.current = { height: list.current.scrollHeight, top: list.current.scrollTop };
      setMessages((previous) => mergeMessages(previous, data.items));
      setHasOlder(data.has_more);
      setError(null);
    } catch (ex) { if (alive.current) setError(ex); }
    finally { if (alive.current) setOlderBusy(false); }
  };

  const send = async (event) => {
    event.preventDefault();
    const body = draft.trim();
    if (!body || body.length > 2000 || sendBusy.current) return;
    // Keep the same request ID for a retry after a lost response.
    if (retryMessage.current?.body !== body) retryMessage.current = {
      body, client_id: Array.from(crypto.getRandomValues(new Uint8Array(16)), (value) => value.toString(16).padStart(2, '0')).join(''),
    };
    sendBusy.current = true;
    setSending(true);
    setSendError('');
    try {
      const { message } = await api(`/conversations/${id}/messages`, { method: 'POST', body: retryMessage.current });
      if (!alive.current) return;
      bottom.current = true;
      setAtBottom(true);
      // Do not advance the polling cursor here: an incoming message may have
      // arrived between the last poll and this send acknowledgement.
      setMessages((previous) => mergeMessages(previous, [message]));
      retryMessage.current = null;
      setDraft('');
      refresh();
      reload.current();
    } catch (ex) { if (alive.current) setSendError(t(ex.message)); }
    finally {
      sendBusy.current = false;
      if (alive.current) { setSending(false); requestAnimationFrame(() => textarea.current?.focus()); }
    }
  };

  const jumpToLatest = () => {
    bottom.current = true;
    setAtBottom(true);
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  };

  if (loading) return <section className="chat-room"><p className="chat-loading" role="status">{t('Opening conversation…')}</p></section>;
  if (!conversation || error?.status === 403 || error?.status === 404) return <section className="chat-room">
    <a className="chat-back" href="#/messages">← {t('All messages')}</a>
    <EmptyState title="Conversation unavailable" text={error?.message || 'We could not open this conversation.'}>
      <button className="btn btn-primary" onClick={() => reload.current()}>{t('Try again')}</button>
    </EmptyState>
  </section>;

  const c = conversation;
  return <section className="chat-room" aria-label={t(`Conversation with ${c.other_user.name}`)}>
    <header className="chat-room-heading">
      <a className="chat-back" href="#/messages" aria-label={t('Back to all messages')}>←</a>
      <Avatar name={c.other_user.name} />
      <div><h2>{c.other_user.name}</h2><p className="muted">{t('About your campus find')}</p></div>
    </header>
    <div className="chat-item">
      {c.listing_cover ? <img src={c.listing_cover} alt="" onError={(e) => { e.currentTarget.hidden = true; }} /> : <span className="chat-item-icon"><MessageIcon /></span>}
      <div>{c.listing_id && ['active', 'reserved'].includes(c.listing_status)
        ? <a href={`#/listing/${c.listing_id}`}>{c.listing_title}</a>
        : <strong>{c.listing_title}</strong>}
        <p>{money(c.listing_price)}{c.listing_status !== 'active' && <span className="chat-item-status">{t(c.listing_status === 'deleted' ? 'Listing removed' : c.listing_status === 'reserved' ? 'Reserved' : 'Sold')}</span>}</p>
      </div>
    </div>
    <DealReview key={c.id} conversation={c} onUpdated={(next) => { setConversation(next); refresh(); reload.current(); }} />
    {error && <div className="chat-notice" role="status">{t('Messages could not update. Your draft is kept.')} <button type="button" className="link-btn" onClick={() => reload.current()}>{t('Retry')}</button></div>}
    <div className="chat-message-list" ref={list} tabIndex={0} aria-label={t('Message history')} onScroll={() => {
      const el = list.current;
      bottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      setAtBottom(bottom.current);
    }}>
      {hasOlder && <button className="btn btn-quiet chat-load-older" type="button" disabled={olderBusy} onClick={loadOlder}>{t(olderBusy ? 'Loading…' : 'Load earlier messages')}</button>}
      {!messages.length && <div className="chat-first-message"><span><MessageIcon /></span><h3>{t('A good find starts with hello.')}</h3><p>{t('Ask about availability, condition or where to meet.')}</p><button className="btn btn-quiet" type="button" onClick={() => { setDraft(t('Hi! Is this still available?')); textarea.current?.focus(); }}>{t('Is this still available?')}</button></div>}
      <ol className="chat-bubbles">{messages.map((message, index) => {
        const mine = message.sender_id === user.id;
        const date = dateOf(message.created_at);
        const showDate = !index || dateOf(messages[index - 1].created_at).toDateString() !== date.toDateString();
        return <li key={message.id}>
          {showDate && <p className="chat-date">{formatDate(date)}</p>}
          <div className={`chat-bubble${mine ? ' is-mine' : ''}`}>
            <span className="visually-hidden">{mine ? t('You') : c.other_user.name}: </span>
            <p>{message.body}</p><time dateTime={date.toISOString()}>{date.toLocaleTimeString(tag, { hour: '2-digit', minute: '2-digit' })}</time>
          </div>
        </li>;
      })}</ol>
    </div>
    <p className="visually-hidden" role="status">{messages.length ? `${t('Messages loaded:')} ${messages.length}. ${messages.at(-1).sender_id === user.id ? t('Latest message sent by you.') : t(`Latest message from ${c.other_user.name}.`)}` : t('No messages yet.')}</p>
    {!atBottom && <button className="chat-jump" type="button" onClick={jumpToLatest}>↓ {t('Latest messages')}</button>}
    <form className="chat-compose" onSubmit={send}>
      <label className="visually-hidden" htmlFor="chat-message">{t('Your message')}</label>
      <textarea ref={textarea} id="chat-message" rows={2} maxLength={2000} placeholder={t('Write a message…')} value={draft} disabled={sending} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !e.repeat) { e.preventDefault(); e.currentTarget.form.requestSubmit(); }
      }} />
      <button className="btn btn-primary" type="submit" disabled={sending || !draft.trim()}>{t(sending ? 'Sending…' : 'Send')}<span aria-hidden="true">↗</span></button>
      <div className="chat-compose-meta"><span>{sendError ? <span className="form-error" role="alert">{sendError} {t('Press Send to retry.')}</span> : t('Enter to send · Shift + Enter for a new line')}</span><span>{draft.length}/2000</span></div>
    </form>
  </section>;
}

export default function Messages({ conversationId }) {
  const { user } = useSession();
  const { t } = useLocale();
  const { unread_count } = useChat();
  const openAuth = useOpenAuth();
  useTitle(`${unread_count ? `(${unread_count}) ` : ''}Messages - SduSell`);
  if (!user) return <div className="page narrow"><EmptyState title="Your conversations live here" text="Log in to message sellers and keep track of your campus finds."><button className="btn btn-primary" onClick={() => openAuth('login', 'Log in to view messages')}>{t('Log in')}</button></EmptyState></div>;
  return <div className="page messages-page">
    <div className="messages-heading"><div><p className="eyebrow">{t('FROM A FIND TO A CONVERSATION')}</p><h1 className="page-title">{t('Messages')}<span className="chat-heading-dot">.</span></h1></div><p>{t('Ask. Agree. Meet on campus.')}</p></div>
    <div className={`chat-layout${conversationId !== null ? ' has-conversation' : ''}`}>
      <Inbox selected={conversationId} />
      {conversationId !== null ? <Conversation key={`${user.id}:${conversationId}`} id={conversationId} user={user} /> : <section className="chat-welcome"><span className="chat-welcome-icon"><MessageIcon /></span><h2>{t('Good finds.')}<br />{t('Better conversations.')}</h2><p>{t('Choose a conversation, or find something you love and message the seller.')}</p><a className="btn btn-primary" href="#/">{t('Explore the marketplace')} ↗</a><p className="chat-welcome-note">{t('Your messages stay between you and the other person.')}</p></section>}
    </div>
  </div>;
}

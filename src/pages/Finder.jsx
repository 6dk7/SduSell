import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { Placeholder } from '../components/Artwork.jsx';
import { useOpenAuth } from '../components/AuthDialog.jsx';
import { FavToggle } from '../components/FavToggle.jsx';
import { MessageIcon } from '../components/MessageIcon.jsx';
import { SellerRating } from '../components/SellerRating.jsx';
import { useChat } from '../context/Chat.jsx';
import { useSession } from '../context/Session.jsx';
import { useUI } from '../context/UI.jsx';
import { useLocale } from '../i18n/index.jsx';
import { useFetch, useTitle } from '../lib/hooks.js';
import { navigate, useRoute } from '../lib/router.js';

const KEY_STORAGE = 'sdusell_gemini_key';
const MODEL_STORAGE = 'sdusell_gemini_model';

const STARTER_PROMPTS = [
  'I need a laptop for coding and university under 250,000 ₸',
  'Calculus textbook or study notes near SDU Kaskelen',
  'Good wireless headphones with noise cancelling under 120,000 ₸',
  'Something affordable to furnish a student room in Almaty or Kaskelen',
];

function readStorage(key, fallback = '') {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch { /* ignore blocked storage */ }
}

function RecommendationCard({ item }) {
  const { listing: l, matchScore, badge, reason, tradeoffs } = item;
  const { user } = useSession();
  const { toast } = useUI();
  const { refresh } = useChat();
  const { t, money, timeAgo } = useLocale();
  const openAuth = useOpenAuth();
  const [startingChat, setStartingChat] = useState(false);

  const isOwner = !!user && user.id === l.user_id;
  const canMessage = !isOwner && l.status === 'active';
  const href = `#/listing/${l.id}`;

  const messageSeller = async () => {
    if (!user) return openAuth('login', 'Log in to message the seller');
    setStartingChat(true);
    try {
      const { conversation } = await api('/conversations', { method: 'POST', body: { listing_id: l.id } });
      refresh();
      navigate(`#/messages/${conversation.id}`);
    } catch (ex) {
      toast(ex.message);
    } finally {
      setStartingChat(false);
    }
  };

  return (
    <article className="finder-rec">
      <div className="finder-rec-media-wrap">
        <a className="finder-rec-media" href={href} tabIndex={-1} aria-hidden="true">
          {l.cover ? <img src={l.cover} alt="" loading="lazy" /> : <Placeholder category={l.category} />}
          <span className="card-condition">{t(l.condition === 'new' ? 'New' : 'Pre-loved')}</span>
        </a>
        <FavToggle listing={l} />
      </div>

      <div className="finder-rec-body">
        <div className="finder-rec-badges">
          <span className="finder-badge">{badge}</span>
          <span className="finder-score">{matchScore}% {t('match')}</span>
          {l.status === 'reserved' && <span className="finder-status-tag">{t('Reserved')}</span>}
          {l.negotiable && <span className="finder-status-tag">{t('Negotiable')}</span>}
        </div>

        <div className="finder-rec-top">
          <h3><a href={href}>{l.title}</a></h3>
          <p className="price">{money(l.price)}</p>
        </div>

        <p className="finder-rec-meta">
          {t(l.category)} · {t(l.city)} · {timeAgo(l.created_at)}
        </p>

        {reason && <p className="finder-rec-reason">{reason}</p>}
        {tradeoffs && <p className="finder-rec-tradeoff"><strong>{t('Note')}:</strong> {tradeoffs}</p>}

        <div className="finder-rec-footer">
          <div className="finder-rec-seller">
            <a className="finder-seller-name" href={`#/seller/${l.user_id}`}>{l.seller_name}</a>
            <SellerRating sellerId={l.user_id} average={l.seller_rating} count={l.seller_review_count} />
          </div>
          <div className="finder-rec-actions">
            <a className="btn btn-quiet finder-btn-sm" href={href}>{t('View listing')}</a>
            {canMessage && (
              <button className="btn btn-primary finder-btn-sm" type="button" disabled={startingChat} onClick={messageSeller}>
                <MessageIcon />
                {t(startingChat ? 'Opening…' : 'Message seller')}
              </button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

export default function Finder() {
  useTitle('AI Finder - SduSell');
  const { params } = useRoute();
  const { toast } = useUI();
  const { t } = useLocale();
  const { data: status } = useFetch(() => api('/agent/status'), []);

  const [savedKey, setSavedKey] = useState(() => readStorage(KEY_STORAGE));
  const [keyInput, setKeyInput] = useState(() => readStorage(KEY_STORAGE));
  const [showKey, setShowKey] = useState(false);
  const [model, setModel] = useState(() => readStorage(MODEL_STORAGE, 'gemini-2.5-flash'));
  const [configOpen, setConfigOpen] = useState(() => !readStorage(KEY_STORAGE));

  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState(() => params.get('q') || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const endRef = useRef(null);
  const inputRef = useRef(null);

  const serverKeyConfigured = !!status?.serverKeyConfigured;
  const hasAnyKey = Boolean(savedKey.trim()) || serverKeyConfigured;
  const availableModels = status?.availableModels || ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'];

  // Collapse the API key box automatically if the server already provides a key and the user hasn't opened it.
  useEffect(() => {
    if (status?.serverKeyConfigured && !savedKey) {
      setConfigOpen(false);
    }
  }, [status?.serverKeyConfigured, savedKey]);

  useEffect(() => {
    if (status?.defaultModel && !readStorage(MODEL_STORAGE)) {
      setModel(status.defaultModel);
    }
  }, [status?.defaultModel]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages.length, busy]);

  const saveKey = (e) => {
    e.preventDefault();
    const cleaned = keyInput.trim();
    if (!cleaned) {
      writeStorage(KEY_STORAGE, '');
      setSavedKey('');
      toast(serverKeyConfigured ? 'Cleared personal key; using server key.' : 'Gemini API key cleared.');
      return;
    }
    if (cleaned.length < 10 || /\s/.test(cleaned)) {
      toast('That does not look like a valid Gemini API key.');
      return;
    }
    writeStorage(KEY_STORAGE, cleaned);
    setSavedKey(cleaned);
    setConfigOpen(false);
    setError('');
    toast('Gemini API key saved in this browser.');
  };

  const clearKey = () => {
    writeStorage(KEY_STORAGE, '');
    setSavedKey('');
    setKeyInput('');
    toast('Gemini API key removed.');
  };

  const changeModel = (nextModel) => {
    setModel(nextModel);
    writeStorage(MODEL_STORAGE, nextModel);
  };

  const sendPrompt = async (promptText) => {
    const text = (promptText ?? input).trim();
    if (!text || busy) return;

    if (!hasAnyKey) {
      setConfigOpen(true);
      setError(t('Add your Gemini API key above before searching with the AI agent.'));
      return;
    }

    const history = messages.map((m) => ({
      role: m.role,
      text: m.role === 'model'
        ? [
            m.text,
            ...(m.recommendations || []).map((r) => `Recommended #${r.listing.id} (${r.listing.title}, ${r.listing.price} ₸)`),
          ].filter(Boolean).join('\n')
        : m.text,
    }));

    const userMsg = { id: `u-${Date.now()}`, role: 'user', text };
    setMessages((prev) => [...prev, userMsg]);
    if (promptText === undefined) setInput('');
    setBusy(true);
    setError('');

    try {
      const headers = savedKey.trim() ? { 'x-gemini-api-key': savedKey.trim() } : undefined;
      const res = await api('/agent/find', {
        method: 'POST',
        headers,
        body: { message: text, history, model },
      });

      setMessages((prev) => [
        ...prev,
        {
          id: `m-${Date.now()}`,
          role: 'model',
          text: res.reply,
          recommendations: res.recommendations || [],
          followUpQuestions: res.followUpQuestions || [],
          steps: res.steps || [],
          model: res.model || model,
        },
      ]);
    } catch (ex) {
      setError(t(ex.message));
      if (ex.status === 400 || ex.status === 401) {
        setConfigOpen(true);
      }
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (e) => {
    e.preventDefault();
    sendPrompt();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendPrompt();
    }
  };

  const resetChat = () => {
    setMessages([]);
    setError('');
    inputRef.current?.focus();
  };

  return (
    <div className="page finder-page">
      <div className="finder-head">
        <div>
          <span className="eyebrow">{t('Gemini AI Shopping Agent')}</span>
          <h1 className="page-title">{t('Find the product that fits you')}</h1>
          <p className="muted">
            {t('Describe what you need, your budget, or your campus city. The agent searches live SduSell listings, compares specs and seller reviews, and ranks the best matches.')}
          </p>
        </div>
        <div className="finder-head-actions">
          <button
            className="btn btn-quiet finder-btn-sm"
            type="button"
            onClick={() => setConfigOpen((v) => !v)}
            aria-expanded={String(configOpen)}
          >
            <span className={`finder-key-dot ${hasAnyKey ? 'is-ready' : 'is-missing'}`} aria-hidden="true" />
            {t(savedKey ? 'Personal Gemini key' : serverKeyConfigured ? 'Server Gemini key' : 'Add Gemini API key')}
          </button>
          {messages.length > 0 && (
            <button className="btn btn-quiet finder-btn-sm" type="button" onClick={resetChat} disabled={busy}>
              {t('New search')}
            </button>
          )}
        </div>
      </div>

      {configOpen && (
        <section className="finder-config" aria-label={t('Gemini API settings')}>
          <form className="finder-config-form" onSubmit={saveKey}>
            <div className="finder-config-copy">
              <h2>{t('Gemini API Key')}</h2>
              <p className="muted">
                {t(serverKeyConfigured
                  ? 'A server Gemini key is active. You can optionally enter your own key to override it.'
                  : 'Enter a Google Gemini API key to power the agent. Your key stays in your browser and is never saved on our server.')}{' '}
                <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">
                  {t('Get a key in Google AI Studio')} ↗
                </a>
              </p>
            </div>

            <div className="finder-config-controls">
              <div className="field finder-key-field">
                <label htmlFor="gemini-key-input">{t('API Key')}</label>
                <div className="finder-key-row">
                  <input
                    id="gemini-key-input"
                    type={showKey ? 'text' : 'password'}
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                    placeholder="AIza..."
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    className="btn btn-quiet finder-btn-sm"
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                  >
                    {t(showKey ? 'Hide' : 'Show')}
                  </button>
                </div>
              </div>

              <div className="field finder-model-field">
                <label htmlFor="gemini-model-select">{t('Gemini Model')}</label>
                <select
                  id="gemini-model-select"
                  value={model}
                  onChange={(e) => changeModel(e.target.value)}
                >
                  {availableModels.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </div>

              <div className="finder-key-buttons">
                <button className="btn btn-primary finder-btn-sm" type="submit">{t('Save key')}</button>
                {savedKey && (
                  <button className="btn btn-quiet finder-btn-sm" type="button" onClick={clearKey}>{t('Clear')}</button>
                )}
              </div>
            </div>
          </form>
        </section>
      )}

      <section className="finder-shell" aria-label={t('AI Product Finder conversation')}>
        <div className="finder-thread">
          {messages.length === 0 && (
            <div className="finder-empty">
              <div className="finder-empty-icon" aria-hidden="true">✦</div>
              <h2>{t('Tell me what you are looking for')}</h2>
              <p className="muted">
                {t('Mention your use case, max budget in tenge, preferred city (like Kaskelen or Almaty), or condition. Works in English, Russian, and Kazakh.')}
              </p>
              <div className="finder-starters">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="finder-starter-chip"
                    onClick={() => sendPrompt(t(prompt))}
                    disabled={busy}
                  >
                    {t(prompt)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m) => (
            <div key={m.id} className={`finder-turn ${m.role === 'user' ? 'is-user' : 'is-agent'}`}>
              {m.role === 'user' ? (
                <div className="finder-user-bubble">{m.text}</div>
              ) : (
                <div className="finder-agent-block">
                  {m.steps?.length > 0 && (
                    <details className="finder-steps">
                      <summary>
                        {t('Searched SduSell')} ({t('Steps')}: {m.steps.length} · {m.model})
                      </summary>
                      <ul>
                        {m.steps.map((s, idx) => (
                          <li key={idx}>{s.summary}</li>
                        ))}
                      </ul>
                    </details>
                  )}

                  <div className="finder-agent-reply">{m.text}</div>

                  {m.recommendations?.length > 0 && (
                    <div className="finder-recs">
                      {m.recommendations.map((rec) => (
                        <RecommendationCard key={rec.listing.id} item={rec} />
                      ))}
                    </div>
                  )}

                  {m.followUpQuestions?.length > 0 && (
                    <div className="finder-followups" aria-label={t('Suggested follow-ups')}>
                      {m.followUpQuestions.map((q) => (
                        <button
                          key={q}
                          type="button"
                          className="finder-followup-chip"
                          disabled={busy}
                          onClick={() => sendPrompt(q)}
                        >
                          {q}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}

          {busy && (
            <div className="finder-turn is-agent" role="status" aria-live="polite">
              <div className="finder-thinking">
                <span className="finder-spinner" aria-hidden="true" />
                <span>{t('Searching live SduSell listings and comparing matches…')}</span>
              </div>
            </div>
          )}

          <div ref={endRef} />
        </div>

        <form className="finder-compose" onSubmit={onSubmit}>
          {error && <p className="form-error finder-error" role="alert">{error}</p>}
          <div className="finder-compose-row">
            <textarea
              ref={inputRef}
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={t('e.g., I need a lightweight laptop for CS classes under 250,000 ₸ near Kaskelen or Almaty…')}
              aria-label={t('Describe what product you need')}
              maxLength={1500}
              disabled={busy}
            />
            <button className="btn btn-primary" type="submit" disabled={busy || !input.trim()}>
              {t(busy ? 'Finding…' : 'Find matches')}
            </button>
          </div>
          <p className="finder-compose-hint">
            {t('Press Enter to search, Shift+Enter for a new line')} · {t('Powered by')} {model}
          </p>
        </form>
      </section>
    </div>
  );
}

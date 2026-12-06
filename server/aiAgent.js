// Gemini AI Shopping Agent for SduSell.
// Uses Node's built-in fetch and Gemini function calling to search live SQLite listings
// and recommend the most suitable products for a user's needs.

const { db, CATEGORIES, CITIES, LISTING_TYPES } = require('./db');

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_MODEL = 'gemini-2.5-flash';
const AVAILABLE_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
];
const MAX_STEPS = 6;
const MAX_HISTORY_MESSAGES = 10;
const GEMINI_TIMEOUT_MS = 25_000;

class AgentError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function getServerApiKey() {
  const raw = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
  return raw.trim();
}

function resolveApiKey(headerKey, bodyKey) {
  const candidate = [headerKey, bodyKey, getServerApiKey()].find(
    (v) => typeof v === 'string' && v.trim().length > 0,
  );
  if (!candidate) {
    throw new AgentError(400, 'Please enter your Gemini API key (or configure GEMINI_API_KEY on the server).');
  }
  const key = candidate.trim();
  if (key.length < 10 || key.length > 256 || /\s/.test(key)) {
    throw new AgentError(400, 'The Gemini API key format looks invalid.');
  }
  return key;
}

function resolveModel(requested) {
  if (!requested) return DEFAULT_MODEL;
  if (typeof requested !== 'string' || !AVAILABLE_MODELS.includes(requested)) {
    throw new AgentError(400, `Unsupported Gemini model. Choose one of: ${AVAILABLE_MODELS.join(', ')}`);
  }
  return requested;
}

function getMarketplaceStats() {
  const byCategory = db.prepare(`
    SELECT category, COUNT(*) AS count, MIN(price) AS min_price, MAX(price) AS max_price
    FROM listings
    WHERE status IN ('active', 'reserved') AND listing_type != 'wanted'
    GROUP BY category
    ORDER BY count DESC
  `).all();

  const byCity = db.prepare(`
    SELECT city, COUNT(*) AS count
    FROM listings
    WHERE status IN ('active', 'reserved') AND listing_type != 'wanted'
    GROUP BY city
    ORDER BY count DESC
  `).all();

  const totalActive = byCategory.reduce((sum, r) => sum + r.count, 0);
  return {
    totalActive,
    categories: CATEGORIES,
    cities: CITIES,
    byCategory,
    byCity,
  };
}

function searchListings(args = {}) {
  const where = ["l.status IN ('active', 'reserved')"];
  const params = [];

  const listingType = typeof args.listingType === 'string' && LISTING_TYPES.includes(args.listingType)
    ? args.listingType
    : null;
  if (listingType) {
    where.push('l.listing_type = ?');
    params.push(listingType);
  } else {
    where.push("l.listing_type != 'wanted'");
  }

  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase().slice(0, 100) : '';
  if (query) {
    for (const word of query.split(/\s+/).slice(0, 6)) {
      where.push("l.search_text LIKE ? ESCAPE '\\'");
      params.push(`%${word.replace(/[\\%_]/g, '\\$&')}%`);
    }
  }

  if (typeof args.category === 'string' && CATEGORIES.includes(args.category)) {
    where.push('l.category = ?');
    params.push(args.category);
  }
  if (typeof args.city === 'string' && CITIES.includes(args.city)) {
    where.push('l.city = ?');
    params.push(args.city);
  }
  if (args.condition === 'new' || args.condition === 'used') {
    where.push('l.condition = ?');
    params.push(args.condition);
  }
  if (Number.isFinite(Number(args.minPrice)) && Number(args.minPrice) >= 0) {
    where.push('l.price >= ?');
    params.push(Math.floor(Number(args.minPrice)));
  }
  if (Number.isFinite(Number(args.maxPrice)) && Number(args.maxPrice) >= 0) {
    where.push('l.price <= ?');
    params.push(Math.floor(Number(args.maxPrice)));
  }

  const order = {
    price_asc: 'l.price ASC, l.id DESC',
    price_desc: 'l.price DESC, l.id DESC',
    popular: 'l.views DESC, l.id DESC',
  }[args.sort] || 'l.created_at DESC, l.id DESC';

  const limit = Math.min(Math.max(parseInt(args.limit, 10) || 12, 1), 25);

  const rows = db.prepare(`
    SELECT l.id, l.title, l.description, l.price, l.category, l.city, l.condition,
           l.listing_type, l.subject, l.course, l.negotiable, l.status, l.views, l.created_at,
           u.name AS seller_name,
           (SELECT COUNT(*) FROM reviews r JOIN completed_sales s ON s.id = r.sale_id WHERE s.seller_id = l.user_id) AS seller_review_count,
           (SELECT ROUND(AVG(r.rating), 1) FROM reviews r JOIN completed_sales s ON s.id = r.sale_id WHERE s.seller_id = l.user_id) AS seller_rating
    FROM listings l
    JOIN users u ON u.id = l.user_id
    WHERE ${where.join(' AND ')}
    ORDER BY ${order}
    LIMIT ?
  `).all(...params, limit);

  return {
    count: rows.length,
    listings: rows.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description.slice(0, 320),
      price: r.price,
      category: r.category,
      city: r.city,
      condition: r.condition,
      listing_type: r.listing_type,
      subject: r.subject,
      course: r.course,
      negotiable: !!r.negotiable,
      status: r.status,
      views: r.views,
      seller_name: r.seller_name,
      seller_rating: r.seller_rating,
      seller_review_count: r.seller_review_count,
    })),
  };
}

function getListingDetails(args = {}) {
  const id = Number(args.listingId);
  if (!Number.isSafeInteger(id) || id < 1) {
    return { error: 'Invalid listingId' };
  }
  const row = db.prepare(`
    SELECT l.id, l.title, l.description, l.price, l.category, l.city, l.condition,
           l.listing_type, l.subject, l.course, l.negotiable, l.status, l.views, l.created_at,
           l.user_id AS seller_id, u.name AS seller_name, u.city AS seller_city,
           (SELECT COUNT(*) FROM reviews r JOIN completed_sales s ON s.id = r.sale_id WHERE s.seller_id = l.user_id) AS seller_review_count,
           (SELECT ROUND(AVG(r.rating), 1) FROM reviews r JOIN completed_sales s ON s.id = r.sale_id WHERE s.seller_id = l.user_id) AS seller_rating
    FROM listings l
    JOIN users u ON u.id = l.user_id
    WHERE l.id = ? AND l.status != 'sold'
  `).get(id);

  if (!row) return { error: 'Listing not found or already sold' };

  const recentReviews = db.prepare(`
    SELECT r.rating, r.body, s.listing_title
    FROM reviews r
    JOIN completed_sales s ON s.id = r.sale_id
    WHERE s.seller_id = ?
    ORDER BY r.created_at DESC, r.id DESC
    LIMIT 3
  `).all(row.seller_id);

  return {
    ...row,
    negotiable: !!row.negotiable,
    recent_seller_reviews: recentReviews,
  };
}

function hydrateListings(ids, viewerId = 0) {
  const cleanIds = [...new Set(ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (!cleanIds.length) return new Map();

  const placeholders = cleanIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT l.id, l.title, l.description, l.price, l.category, l.city, l.condition,
           l.listing_type, l.subject, l.course, l.negotiable, l.status, l.views, l.created_at, l.user_id,
           u.name AS seller_name,
           (SELECT url FROM images WHERE listing_id = l.id ORDER BY position LIMIT 1) AS cover,
           EXISTS(SELECT 1 FROM favorites f WHERE f.listing_id = l.id AND f.user_id = ?) AS favorited,
           EXISTS(SELECT 1 FROM completed_sales sale WHERE sale.listing_id = l.id) AS sale_completed,
           (SELECT COUNT(*) FROM reviews r JOIN completed_sales s ON s.id = r.sale_id WHERE s.seller_id = l.user_id) AS seller_review_count,
           (SELECT ROUND(AVG(r.rating), 1) FROM reviews r JOIN completed_sales s ON s.id = r.sale_id WHERE s.seller_id = l.user_id) AS seller_rating
    FROM listings l
    JOIN users u ON u.id = l.user_id
    WHERE l.id IN (${placeholders}) AND l.status != 'sold'
  `).all(viewerId, ...cleanIds);

  const map = new Map();
  for (const row of rows) {
    map.set(row.id, {
      ...row,
      negotiable: !!row.negotiable,
      favorited: !!row.favorited,
      sale_completed: !!row.sale_completed,
    });
  }
  return map;
}

const TOOL_DECLARATIONS = [
  {
    name: 'get_marketplace_stats',
    description: 'Get active listing counts per category and city, available categories, cities, and min/max prices on SduSell.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'search_listings',
    description: 'Search live active and reserved listings on SduSell. Listings may be written in English, Russian, or Kazakh, so try relevant keywords in those languages or browse by category if a specific keyword returns 0 results.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional search words matched against title, description, subject, and course. Keep queries short (1-2 keywords) for broader recall.' },
        category: { type: 'string', enum: CATEGORIES, description: 'Exact category filter.' },
        city: { type: 'string', enum: CITIES, description: 'Exact city filter (e.g. Kaskelen, Almaty, Astana).' },
        minPrice: { type: 'integer', description: 'Minimum price in KZT (tenge).' },
        maxPrice: { type: 'integer', description: 'Maximum price in KZT (tenge).' },
        condition: { type: 'string', enum: ['new', 'used'] },
        listingType: { type: 'string', enum: LISTING_TYPES },
        sort: { type: 'string', enum: ['newest', 'price_asc', 'price_desc', 'popular'] },
        limit: { type: 'integer', description: 'Number of results to return (1-25, default 12).' },
      },
    },
  },
  {
    name: 'get_listing_details',
    description: 'Fetch full description, seller rating, and recent reviews for a specific listing ID before recommending it.',
    parameters: {
      type: 'object',
      properties: {
        listingId: { type: 'integer', description: 'The ID of the listing to inspect.' },
      },
      required: ['listingId'],
    },
  },
  {
    name: 'submit_recommendations',
    description: 'Submit the final ranked product recommendations and helpful explanation to the user after searching the marketplace.',
    parameters: {
      type: 'object',
      properties: {
        reply: {
          type: 'string',
          description: 'Conversational answer explaining the best matches, why they fit, or noting if nothing exact is available and suggesting closest alternatives.',
        },
        recommendations: {
          type: 'array',
          description: 'Ranked list of up to 5 most suitable listing IDs observed from tool results (best match first). Empty array if no suitable listings exist.',
          items: {
            type: 'object',
            properties: {
              listingId: { type: 'integer', description: 'Exact listing ID returned by search_listings or get_listing_details.' },
              matchScore: { type: 'integer', description: 'Suitability score from 1 to 100.' },
              badge: { type: 'string', description: 'Short 1-3 word label such as "Best match", "Best value", "Near SDU", or "Top rated".' },
              reason: { type: 'string', description: '1-2 sentences explaining why this item suits what the user needs.' },
              tradeoffs: { type: 'string', description: 'Optional honest caveat (e.g. location, used condition, slightly above budget).' },
            },
            required: ['listingId', 'matchScore', 'badge', 'reason'],
          },
        },
        followUpQuestions: {
          type: 'array',
          description: 'Up to 3 short clickable follow-up suggestions the user might want to ask next.',
          items: { type: 'string' },
        },
      },
      required: ['reply', 'recommendations'],
    },
  },
];

const SYSTEM_INSTRUCTION = `You are SduSell AI Finder, a sharp, honest shopping assistant for SduSell — a student and local classifieds marketplace in Kazakhstan (especially around SDU University in Kaskelen, plus Almaty, Astana, and other cities). Prices are in Kazakhstani tenge (₸ / KZT).

Your job: help the user find the most suitable product currently listed on SduSell.

How to work:
1. Always inspect live inventory with your tools before recommending anything. Never invent listings, prices, specs, cities, or listing IDs.
2. Listings are often written in Russian, English, or Kazakh (e.g., laptop = ноутбук / macbook, headphones = наушники, textbook = учебник / книга, bike = велосипед, desk = стол). If an English search returns few or no results, search with Russian equivalents or search by category without a narrow query!
3. Check relevant candidates with search_listings (and get_listing_details when comparing close finalists or checking seller reviews). Consider: functionality/specs fit, budget, price/value, negotiability, condition, city proximity (e.g. Kaskelen is where SDU campus is; Almaty is nearby), and seller reputation.
4. When you have enough information to answer or recommend, call submit_recommendations with up to 5 ranked listings (only IDs you observed in tool outputs). If the user's request is completely ambiguous (e.g. "hi"), you can reply naturally asking 1-2 quick clarifying questions without recommending random items.
5. Be honest about tradeoffs (e.g. if a great item is in Astana while the user asked for Almaty, or slightly over budget, or reserved). If nothing fits at all, say so honestly and suggest posting a "wanted" listing or broadening criteria.
6. Reply in the same language the user writes in (English, Russian, or Kazakh). Keep explanations concise and practical.`;

function summarizeStep(name, args, result) {
  if (name === 'get_marketplace_stats') {
    return `Checked marketplace inventory (${result.totalActive} active listings)`;
  }
  if (name === 'search_listings') {
    const parts = [];
    if (args?.query) parts.push(`"${args.query}"`);
    if (args?.category) parts.push(args.category);
    if (args?.city) parts.push(args.city);
    if (args?.maxPrice !== undefined) parts.push(`≤ ${args.maxPrice} ₸`);
    const desc = parts.length ? parts.join(' · ') : 'all active listings';
    return `Searched ${desc} (${result.count} found)`;
  }
  if (name === 'get_listing_details') {
    return result.title ? `Inspected #${result.id}: ${result.title}` : `Checked listing #${args?.listingId}`;
  }
  return name;
}

function tryParseJsonReply(text) {
  const trimmed = (text || '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  if (!candidate.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed.reply === 'string') return parsed;
  } catch { /* plain text reply */ }
  return null;
}

async function callGemini({ apiKey, model, contents, fetchFn }) {
  const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

  let res;
  try {
    res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
        contents,
        tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        generationConfig: { temperature: 0.3 },
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new AgentError(504, 'Gemini took too long to respond. Please try again.');
    }
    throw new AgentError(502, 'Could not reach the Gemini API. Check your network connection.');
  } finally {
    clearTimeout(timer);
  }

  let payload = null;
  try {
    payload = await res.json();
  } catch { /* non-JSON body */ }

  if (!res.ok) {
    const apiMessage = payload?.error?.message || '';
    if (res.status === 400 && /api key/i.test(apiMessage)) {
      throw new AgentError(400, 'Gemini rejected the API key. Double-check that it is valid.');
    }
    if (res.status === 401 || res.status === 403) {
      throw new AgentError(401, 'Gemini API key is unauthorized or lacks access to this model.');
    }
    if (res.status === 429) {
      throw new AgentError(429, 'Gemini API rate limit or quota exceeded. Try again shortly or switch models.');
    }
    throw new AgentError(502, apiMessage ? `Gemini error: ${apiMessage.slice(0, 220)}` : 'Gemini request failed.');
  }

  return payload;
}

function buildFinalResult(rawArgs, steps, viewerId) {
  const rawRecs = Array.isArray(rawArgs?.recommendations) ? rawArgs.recommendations : [];
  const requestedIds = rawRecs.map((r) => Number(r?.listingId)).filter((id) => Number.isSafeInteger(id) && id > 0);
  const hydrated = hydrateListings(requestedIds, viewerId);

  const seen = new Set();
  const recommendations = [];
  for (const item of rawRecs) {
    const id = Number(item?.listingId);
    const listing = hydrated.get(id);
    if (!listing || seen.has(id)) continue;
    seen.add(id);
    const score = Number.isFinite(Number(item.matchScore))
      ? Math.min(100, Math.max(1, Math.round(Number(item.matchScore))))
      : 85;
    recommendations.push({
      listing,
      matchScore: score,
      badge: typeof item.badge === 'string' && item.badge.trim() ? item.badge.trim().slice(0, 32) : 'Recommended',
      reason: typeof item.reason === 'string' ? item.reason.trim().slice(0, 400) : '',
      tradeoffs: typeof item.tradeoffs === 'string' ? item.tradeoffs.trim().slice(0, 260) : '',
    });
    if (recommendations.length >= 5) break;
  }

  const followUpQuestions = Array.isArray(rawArgs?.followUpQuestions)
    ? rawArgs.followUpQuestions
        .filter((q) => typeof q === 'string' && q.trim().length > 0)
        .map((q) => q.trim().slice(0, 120))
        .slice(0, 3)
    : [];

  return {
    reply: typeof rawArgs?.reply === 'string' && rawArgs.reply.trim()
      ? rawArgs.reply.trim()
      : 'Here is what I found on SduSell.',
    recommendations,
    followUpQuestions,
    steps,
  };
}

async function runProductFinder({
  message,
  history = [],
  apiKey,
  model = DEFAULT_MODEL,
  viewerId = 0,
  fetchFn = globalThis.fetch,
}) {
  if (typeof message !== 'string' || !message.trim()) {
    throw new AgentError(400, 'Please describe what product you are looking for.');
  }
  const cleanMessage = message.trim().slice(0, 1500);
  const selectedModel = resolveModel(model);

  const contents = [];
  if (Array.isArray(history)) {
    for (const turn of history.slice(-MAX_HISTORY_MESSAGES)) {
      if (!turn || typeof turn.text !== 'string' || !turn.text.trim()) continue;
      const role = turn.role === 'model' ? 'model' : 'user';
      contents.push({ role, parts: [{ text: turn.text.trim().slice(0, 2000) }] });
    }
  }
  contents.push({ role: 'user', parts: [{ text: cleanMessage }] });

  const steps = [];

  for (let step = 0; step < MAX_STEPS; step++) {
    const payload = await callGemini({ apiKey, model: selectedModel, contents, fetchFn });
    const candidate = payload?.candidates?.[0];
    const modelContent = candidate?.content;
    const parts = Array.isArray(modelContent?.parts) ? modelContent.parts : [];

    if (!parts.length) {
      const reason = candidate?.finishReason;
      if (reason === 'SAFETY') {
        throw new AgentError(400, 'Your request could not be processed by Gemini safety filters. Try rephrasing.');
      }
      throw new AgentError(502, 'Gemini returned an empty response. Please try again.');
    }

    const functionCalls = parts.filter((p) => p.functionCall && typeof p.functionCall.name === 'string');

    if (!functionCalls.length) {
      const text = parts.map((p) => p.text || '').join('\n').trim();
      const parsed = tryParseJsonReply(text);
      if (parsed) {
        return { ...buildFinalResult(parsed, steps, viewerId), model: selectedModel };
      }
      return {
        reply: text || 'Could you share a bit more detail about what you are looking for?',
        recommendations: [],
        followUpQuestions: [],
        steps,
        model: selectedModel,
      };
    }

    const submitCall = functionCalls.find((p) => p.functionCall.name === 'submit_recommendations');
    if (submitCall) {
      return {
        ...buildFinalResult(submitCall.functionCall.args || {}, steps, viewerId),
        model: selectedModel,
      };
    }

    // Preserve the exact model turn (including thought signatures if present) and respond with tool outputs.
    contents.push({ role: 'model', parts });

    const responseParts = [];
    for (const part of functionCalls) {
      const { name, args = {} } = part.functionCall;
      let result;
      if (name === 'get_marketplace_stats') result = getMarketplaceStats();
      else if (name === 'search_listings') result = searchListings(args);
      else if (name === 'get_listing_details') result = getListingDetails(args);
      else result = { error: `Unknown tool: ${name}` };

      steps.push({ tool: name, summary: summarizeStep(name, args, result) });
      responseParts.push({
        functionResponse: {
          name,
          response: { result },
        },
      });
    }

    contents.push({ role: 'user', parts: responseParts });
  }

  // If max steps reached without calling submit_recommendations, make one final tool-free wrap-up call.
  contents.push({
    role: 'user',
    parts: [{
      text: 'Summarize your best matching listing IDs now as a JSON object with keys "reply", "recommendations" (array of {listingId, matchScore, badge, reason, tradeoffs}), and "followUpQuestions".',
    }],
  });
  const finalPayload = await callGemini({ apiKey, model: selectedModel, contents, fetchFn });
  const finalParts = finalPayload?.candidates?.[0]?.content?.parts || [];
  const finalSubmit = finalParts.find((p) => p.functionCall?.name === 'submit_recommendations');
  if (finalSubmit) {
    return {
      ...buildFinalResult(finalSubmit.functionCall.args || {}, steps, viewerId),
      model: selectedModel,
    };
  }
  const finalText = finalParts.map((p) => p.text || '').join('\n').trim();
  const parsed = tryParseJsonReply(finalText);
  if (parsed) {
    return { ...buildFinalResult(parsed, steps, viewerId), model: selectedModel };
  }
  return {
    reply: finalText || 'I searched the marketplace, please refine your request and try again.',
    recommendations: [],
    followUpQuestions: [],
    steps,
    model: selectedModel,
  };
}

module.exports = {
  AgentError,
  AVAILABLE_MODELS,
  DEFAULT_MODEL,
  getServerApiKey,
  resolveApiKey,
  resolveModel,
  getMarketplaceStats,
  searchListings,
  getListingDetails,
  runProductFinder,
};

# SduSell

A classifieds marketplace in the style of OLX.kz and Facebook Marketplace. Students and neighbours post things for sale, browse by category and city, save favorites, and contact sellers by phone or WhatsApp.

The frontend is a React 19 app built with Vite. The backend is still plain Node.js (22.13 or newer) with SQLite and no npm packages, so React and Vite are the only things `npm install` fetches.

## Run it

```bash
cd SduSell
npm install
npm run seed     # optional: 3 demo users and 23 listings
npm run build    # builds the React app into dist/
npm start        # http://localhost:3000 (API + built frontend)
```

Developing the frontend with hot reload, in two terminals:

```bash
npm run dev:server   # API on http://localhost:3000
npm run dev          # React app on http://localhost:5173, proxies /api and /uploads to :3000
```

On Windows PowerShell, to use the React app at `http://localhost:5174` with an API server at `http://localhost:3001`, run these in two terminals:

```powershell
$env:PORT = "3001"
npm run dev:server
```

```powershell
$env:PORT = "3001"
npm run dev -- --port 5174
```

Demo login after seeding: `demo@sdusell.kz` / `password123`.

Other commands:

```bash
npm test                              # discovery, chat, profile, review, theme and i18n tests; throwaway databases
node server/seed.js --reset           # wipe everything and reseed
PORT=8080 npm start                   # change the port
```

## What it does

- Sign up and log in (passwords hashed with scrypt, sessions expire after 14 days)
- Post, edit, delete a listing; mark it as sold or available again
- Up to 8 photos per listing, resized in the browser before upload; choose the cover photo
- Browse with search (works for Russian and English), category, city, price range, condition and sort
- Listing page with gallery, "Show phone number", WhatsApp link, seller info and view count
- Favorites and a "My listings" page
- In-app buyer/seller conversations per listing, unread counts and saved message history
- Seller-confirmed deals, buyer reviews (1–5 stars), public seller ratings and review history
- Profile settings: edit your name, phone and city, and add or remove a profile photo
- Student email verification preview for official SDU student addresses
- SDU Finds (`/#/discover`): swipeable discovery cards, saved interests, persistent hidden listings and explained recommendations
- Works on phones; keyboard focus is visible; reduced motion is respected
- Light and dark themes with a header toggle, saved preference and system-theme default
- Three interface languages (English, Russian, Kazakh) with a header switcher; the choice is saved and defaults to the browser language. Prices, dates, plurals and relative times follow the chosen language

## Project layout

```
server/            HTTP server, routes, SQLite, auth, profile photo upload, seed data
index.html         Vite entry (mounts #root)
vite.config.js     React plugin + dev proxy to the API
public/assets/     logo, copied as is into dist/
src/
  main.jsx         entry: providers + <App />
  App.jsx          layout and hash routes
  styles.css       marketplace and chat design
  context/         Session, UI (toast, dialog), Chat (shared inbox and unread counts), Theme
  i18n/            Locale provider + useLocale() (t, money, dates, plurals), language switcher,
                   dictionaries.js / extra.js (EN keys -> RU and KK), translate.js (pure, tested)
  lib/             api.js, router.js (hash routing hook), hooks.js (useFetch), format.js, categories.js
  components/      Header/Footer, AuthDialog, FavToggle, ListingCard, Field, Artwork, States
  pages/           Home, Discovery, Listing, Sell (new + edit), Mine, Favorites, Messages, Profile, Seller
tests/             server tests (node --test)
data/              created on first run: sdusell.db and uploads/ (not committed)
dist/              build output served by the Node server (not committed)
```

Routes: `#/`, `#/listing/3`, `#/sell`, `#/edit/3`, `#/me`, `#/favorites`, `#/discover`, `#/messages`, `#/messages/1`, `#/profile`, `#/seller/1`.

## API

Send `Authorization: Bearer <token>` for the routes marked with a lock. All bodies are JSON.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/meta` | categories and cities |
| GET | `/api/discovery` | optional auth; `limit` (1–50), `exclude` (up to 100 IDs); returns `items` with `reason`, `has_more`, `personalized` |
| POST | `/api/discovery/:id/reaction` | 🔒 `{ "reaction": "like" \| "pass" }`; like adds to Favorites, pass hides the listing |
| POST | `/api/auth/register` | `name, email, password (8+), phone?, city?` returns `token, user` |
| POST | `/api/auth/login` | `email, password` returns `token, user` |
| POST | `/api/auth/logout` | 🔒 |
| GET | `/api/auth/me` | 🔒 |
| GET | `/api/conversations` | 🔒 your conversations and total `unread_count` |
| POST | `/api/conversations` | 🔒 `{ "listing_id": 3 }`; opens or reuses a conversation with the seller |
| GET | `/api/conversations/:id` | 🔒 participant only; listing details and other participant |
| GET | `/api/conversations/:id/messages` | 🔒 latest 50 ascending; `before=<id>` loads older 50, `after=<id>` loads next 100; returns `items, has_more` |
| POST | `/api/conversations/:id/messages` | 🔒 `{ "body": "Hello!", "client_id": "unique-request-id" }`; text 1–2000 characters; retrying the same ID is idempotent |
| POST | `/api/conversations/:id/read` | 🔒 `{ "message_id": 12 }`; advances your read position without marking newer arrivals as read |
| POST | `/api/conversations/:id/complete` | 🔒 seller only, after messages from both participants; confirms this buyer and marks the listing sold |
| POST | `/api/conversations/:id/review` | 🔒 confirmed buyer only; `{ "rating": 5, "body": "Item was as described." }`; one review per completed sale |
| GET | `/api/users/:id/reviews` | public seller details, average/count, star distribution and 10 reviews per page (`page=1`) |
| PUT | `/api/auth/me` | 🔒 `name, phone, city, avatar?` (avatar is an image data URL or empty string to remove it) |
| GET | `/api/listings` | query: `q, category, city, min, max, condition, sort, page, limit, seller` |
| GET | `/api/listings?mine=1` | 🔒 your listings, including sold |
| GET | `/api/listings?favorites=1` | 🔒 |
| GET | `/api/listings/:id` | includes `images` and `seller` |
| POST | `/api/listings` | 🔒 `title, description, price, category, city, condition, negotiable, images[]` |
| PUT | `/api/listings/:id` | 🔒 owner only |
| PATCH | `/api/listings/:id/status` | 🔒 owner only, `{ "status": "sold" \| "active" \| "reserved" }`; a confirmed completed sale cannot be reopened |
| DELETE | `/api/listings/:id` | 🔒 owner only |
| POST / DELETE | `/api/listings/:id/favorite` | 🔒 |

`sort` is one of `price_asc`, `price_desc`, `popular`; the default is newest first. `images` holds PNG, JPEG or WebP data URLs (new photos) or `/uploads/...` paths (photos to keep).

Quick try from a terminal:

```bash
curl localhost:3000/api/listings?q=iphone
curl -X POST localhost:3000/api/auth/login -H 'Content-Type: application/json' \
     -d '{"email":"demo@sdusell.kz","password":"password123"}'
```

## Before you put it on the internet

This is a solid course project, not a production service. Things to add first:

- Serve it over HTTPS (for example behind Caddy or nginx); tokens are sent in a header
- Move the rate limiter and sessions out of memory if you run more than one server
- Email verification and password reset
- Report and moderation tools for listings
- Backups for `data/`

## Profile and student verification

Sign in and open **Profile & verification** from the account menu, or go directly to `http://localhost:3000/#/profile`. The profile form saves a user's name, phone number, city and optional photo through `PUT /api/auth/me`. The browser resizes photos before upload. The server stores the image in `data/uploads/` and records its path in the `users.avatar_url` field in SQLite. Existing databases gain this optional field automatically when the server starts.

The university email panel is a preview only. It accepts an address ending in `@stu.sdu.edu.kz` and shows a clear status message, but it does not send an email, save a verification request, or mark an account verified. Before implementing real verification, confirm accepted student email domains with SDU, then add server-side request storage, rate limits, expiring one-time tokens, confirmation handling and a persisted verification status. A client-side suffix check is not proof of identity.

## Ideas for next steps

- Kazakh and Russian interface language switch
- Photo attachments and optional real-time delivery for chat
- Account email changes, privacy settings and recovery
- Connect student verification to a mail provider and persisted verified status
- Promoted listings, saved searches, listing expiry after 30 days

## SDU Finds

Open `http://localhost:3000/#/discover`. Save a listing to influence recommendations; use “Not for me” to hide it. Guests can browse without logging in. A collection ends after the available listings or 100 cards.

The rule-based algorithm prioritizes favorite categories and mixes in other categories. It excludes sold, owned, saved and hidden listings. Preferences persist in SQLite; ordinary skips only last for the current collection.

## Buyer and seller chat

Log in, open another user's active listing, and choose **Message seller**. Find your conversations through the message icon or **Messages** in the account menu. A seller without a phone number can still receive messages. Each buyer gets one conversation per listing; only the two participants can access its details, messages or read position.

The open conversation checks for new messages every three seconds; the shared inbox and unread badge update every five seconds. Polling pauses while the tab is hidden and resumes when it becomes visible. This version uses HTTP polling, without WebSockets, email or push notifications. Enter sends a message; Shift + Enter adds a new line. Earlier messages load in batches. Failed sends retain the text and reuse a request ID when retried to prevent duplicates after a lost response.

Messages and independent read positions persist in SQLite. A conversation is marked as read while visible and scrolled to the latest messages. Existing conversations remain available after an item is sold or deleted; a deleted listing keeps its title, price and cover snapshot in the conversation. The new tables are created automatically on startup, preserving existing accounts and listings.

For a demo, use two accounts in separate browser profiles (or normal/private windows): start a conversation as the buyer, reply as the seller, and check the unread badge before opening the conversation. API tests use temporary databases and cover participant isolation, validation, retries, read positions, history pagination and sold/deleted listings.

## Seller reviews

After handing over an item, the seller opens the buyer's conversation and chooses **Confirm sale to this buyer**. Both participants must have sent a message. This records the selected buyer and marks the listing sold in one transaction. Merely marking a listing sold does not enable reviews. A confirmed listing cannot be reopened or assigned to a second buyer.

Only that buyer can choose **Leave a review**: a whole-number rating from 1 to 5 and 10–1000 Unicode characters of text. Reviews are public and cannot be edited. Repeating an identical submission returns the original review; different content for an already reviewed sale returns 409. The server checks permissions independently of the buttons, with SQLite foreign keys and unique constraints protecting the relationships.

Open a seller's rating from any of their listings, from the completed conversation, or from **Your seller reputation** in your own profile. `#/seller/1` shows their average rating, total, star distribution and review history, ten reviews per page. Without reviews the rating is absent rather than zero. Deleting the listing preserves the completed deal, its title snapshot and the review.

These are seller-confirmed deals: SduSell does not process payments or independently verify handovers. Collusion and multiple accounts remain possible; review moderation and abuse reports are future work. See [REVIEWS_DEFENSE.md](REVIEWS_DEFENSE.md) for the Russian explanation, isolated demo commands and questions for the project defense.

## Light and dark themes

Use the moon/sun button in the header to switch themes, with or without signing in. The choice is stored in this browser and survives reloads; other open SduSell tabs follow the change. On a first visit, the theme follows the device preference until a theme is selected manually. If browser storage is blocked, the toggle still works for the current visit. The initial theme is applied before styles load, and native form controls follow the selected color scheme. Photos and product illustrations retain their original colors.

## Translations

All visible text goes through `t('English text')` from `useLocale()` (`src/i18n`). The English string is the key; if a Russian or Kazakh translation is missing, the English text is shown. To translate a new string, add it to both `ruExtra` and `kkExtra` in `src/i18n/extra.js` (`npm test` checks that the two languages have the same keys). Strings with a changing part (names, counts) are handled by the patterns in `src/i18n/translate.js` or by helpers such as `listingCount` and `timeAgo` in the locale context.

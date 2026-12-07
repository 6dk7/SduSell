import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { translate } from './translate.js';

const STORAGE_KEY = 'sdusell_locale';
export const LOCALES = [
  { code: 'en', label: 'EN', tag: 'en-US' },
  { code: 'ru', label: 'RU', tag: 'ru-RU' },
  { code: 'kk', label: 'KZ', tag: 'kk-KZ' },
];
const supported = LOCALES.map((l) => l.code);

function detect() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (supported.includes(saved)) return saved;
  } catch { /* storage may be blocked */ }
  const lang = (navigator.language || 'en').slice(0, 2).toLowerCase();
  return supported.includes(lang) ? lang : 'en';
}

const plural = (locale, count, forms) => {
  if (locale === 'ru') return forms.ru[new Intl.PluralRules('ru').select(count)] ?? forms.ru.other;
  if (locale === 'kk') return forms.kk;
  return count === 1 ? forms.en[0] : forms.en[1];
};

const LocaleContext = createContext(null);
export const useLocale = () => useContext(LocaleContext);

export function LocaleProvider({ children }) {
  const [locale, setLocaleState] = useState(detect);
  const tag = LOCALES.find((l) => l.code === locale).tag;

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = translate('SduSell - buy and sell in Kazakhstan', locale);
    const description = document.querySelector('meta[name="description"]');
    if (description) description.content = translate('SduSell is a classifieds marketplace for students and neighbours in Kazakhstan. Post a listing in a minute and chat with buyers by phone or WhatsApp.', locale);
  }, [locale]);

  const setLocale = useCallback((next) => {
    if (!supported.includes(next)) return;
    setLocaleState(next);
    try { localStorage.setItem(STORAGE_KEY, next); } catch { /* keep for this visit */ }
  }, []);

  const value = useMemo(() => {
    const nf = new Intl.NumberFormat(tag);
    const t = (s) => translate(s, locale);
    const f = (n) => nf.format(n);
    return {
      locale, tag, setLocale, t, formatNumber: f,
      money: (n) => (n === 0 ? t('Free price') : `${f(n)} ₸`),
      formatDate: (date, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => date.toLocaleDateString(tag, opts),
      listingCount: (n) => `${f(n)} ${plural(locale, n, {
        en: ['listing', 'listings'],
        ru: { one: 'объявление', few: 'объявления', many: 'объявлений', other: 'объявлений' },
        kk: 'хабарландыру',
      })}`,
      viewCount: (n) => `${f(n)} ${plural(locale, n, {
        en: ['view', 'views'],
        ru: { one: 'просмотр', few: 'просмотра', many: 'просмотров', other: 'просмотра' },
        kk: 'қаралым',
      })}`,
      activeListingCount: (n) => locale === 'en'
        ? `${f(n)} active ${n === 1 ? 'listing' : 'listings'}`
        : `${f(n)} ${plural(locale, n, {
          en: ['', ''],
          ru: { one: 'активное объявление', few: 'активных объявления', many: 'активных объявлений', other: 'активных объявлений' },
          kk: 'белсенді хабарландыру',
        })}`,
      pageSummary: (page, pages) => locale === 'ru' ? `Страница ${f(page)} из ${f(pages)}`
        : locale === 'kk' ? `${f(pages)} беттің ${f(page)}-беті` : `Page ${f(page)} of ${f(pages)}`,
      listingMeta: (city, posted) => locale === 'en' ? `${t(city)}, ${posted}` : `${t(city)} · ${posted}`,
      findsExplored: (n) => locale === 'ru' ? `Просмотрено находок: ${f(n)}`
        : locale === 'kk' ? `${f(n)} табылым қаралды` : `${f(n)} finds explored`,
      timeAgo: (sqlDate) => {
        const d = new Date(sqlDate.replace(' ', 'T') + 'Z');
        const sec = (Date.now() - d.getTime()) / 1000;
        if (sec < 60) return t('just now');
        const min = Math.floor(sec / 60);
        if (min < 60) return locale === 'ru' ? `${min} мин. назад` : locale === 'kk' ? `${min} мин бұрын` : `${min} min ago`;
        const hr = Math.floor(min / 60);
        if (hr < 24) return locale === 'ru' ? `${hr} ч назад` : locale === 'kk' ? `${hr} сағ бұрын` : `${hr} h ago`;
        const day = Math.floor(hr / 24);
        if (day < 30) return day === 1 ? t('yesterday') : locale === 'ru' ? `${day} дн. назад` : locale === 'kk' ? `${day} күн бұрын` : `${day} days ago`;
        return d.toLocaleDateString(tag, { day: 'numeric', month: 'short', year: 'numeric' });
      },
      memberSince: (sqlDate) => new Date(sqlDate.replace(' ', 'T') + 'Z').toLocaleDateString(tag, { month: 'long', year: 'numeric' }),
    };
  }, [locale, tag, setLocale]);

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function LocaleSwitch() {
  const { locale, setLocale, t } = useLocale();
  return <label className="locale-switch">
    <span className="visually-hidden">{t('Choose language')}</span>
    <select aria-label={t('Choose language')} value={locale} onChange={(e) => setLocale(e.target.value)}>
      {LOCALES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
    </select>
  </label>;
}

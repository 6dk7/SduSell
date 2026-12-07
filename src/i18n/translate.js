import { dictionaries } from './dictionaries.js';

// Strings that carry a variable part (names, numbers) and so are not dictionary keys.
const patterns = [
  [/^Because you saved (.+)$/, (m, d, l) => l === 'ru' ? `Потому что вы сохранили: ${d[m[1]] || m[1]}` : `Сіз ${d[m[1]] || m[1]} санатын сақтадыңыз`],
  [/^Results for “(.+)”$/, (m, d, l) => l === 'ru' ? `Результаты по запросу «${m[1]}»` : `«${m[1]}» бойынша нәтиже`],
  [/^Welcome back, (.+)$/, (m, d, l) => l === 'ru' ? `С возвращением, ${m[1]}` : `Қайта қош келдіңіз, ${m[1]}`],
  [/^(Show|Remove) photo (\d+)$/, (m, d, l) => l === 'ru' ? `${m[1] === 'Show' ? 'Показать' : 'Убрать'} фото ${m[2]}` : `${m[2]}-фотоны ${m[1] === 'Show' ? 'көрсету' : 'алып тастау'}`],
  [/^(.+), photo (\d+) of (\d+)$/, (m, d, l) => l === 'ru' ? `${m[1]}, фото ${m[2]} из ${m[3]}` : `${m[1]}, ${m[3]} фотосының ${m[2]}-сі`],
  [/^View (.+)$/, (m, d, l) => l === 'ru' ? `Открыть: ${m[1]}` : `Көру: ${m[1]}`],
  [/^Conversation with (.+)$/, (m, d, l) => l === 'ru' ? `Переписка с ${m[1]}` : `Әңгіме: ${m[1]}`],
  [/^Latest message from (.+)\.$/, (m, d, l) => l === 'ru' ? `Последнее сообщение от ${m[1]}.` : `Соңғы хабарлама: ${m[1]}.`],
  [/^Sold to (.+)\?$/, (m, d, l) => l === 'ru' ? `Продано покупателю: ${m[1]}?` : `Сатылды: ${m[1]}?`],
  [/^You confirmed this sale with (.+)\.$/, (m, d, l) => l === 'ru' ? `Вы подтвердили эту продажу с ${m[1]}.` : `Сіз бұл сатылымды ${m[1]} қатысушысымен растадыңыз.`],
  [/^Your review of (.+) will be public\. One review per completed deal\.$/, (m, d, l) => l === 'ru' ? `Ваш отзыв о ${m[1]} будет публичным. Один отзыв на одну завершённую сделку.` : `${m[1]} туралы пікіріңіз жария болады. Әр аяқталған мәміле үшін бір пікір.`],
  [/^Confirm only after handing “(.+)” to (.+?)\. The listing will be sold, and only this buyer can review you\. This cannot be reassigned or reopened\.$/, (m, d, l) => l === 'ru' ? `Подтверждайте только после того, как передали «${m[1]}» покупателю ${m[2]}. Объявление будет отмечено проданным, и только этот покупатель сможет оставить вам отзыв. Это нельзя передать другому или отменить.` : `«${m[1]}» затын ${m[2]} сатып алушысына тапсырғаннан кейін ғана растаңыз. Хабарландыру сатылды деп белгіленеді, тек осы сатып алушы сізге пікір қалдыра алады. Мұны басқаға ауыстыру немесе қайта ашу мүмкін емес.`],
  [/^“(.+)” and its photos will be removed\. This cannot be undone\.$/, (m, d, l) => l === 'ru' ? `«${m[1]}» и его фотографии будут удалены. Это действие нельзя отменить.` : `«${m[1]}» және оның фотолары өшіріледі. Бұл әрекетті қайтару мүмкін емес.`],
];

export function translate(value, locale) {
  if (typeof value !== 'string' || locale === 'en') return value;
  const dict = dictionaries[locale] || {};
  if (dict[value]) return dict[value];
  for (const [re, fn] of patterns) {
    const m = value.match(re);
    if (m) return fn(m, dict, locale);
  }
  return value;
}

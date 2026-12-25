import type { Locale } from './locale.js';

// The front's SUPPORT_EMAIL (BookedUp-front, src/support.ts).
const SUPPORT_EMAIL = 'support@bookedup.live';

// Without the new address: the old one may be read by someone who should not learn it.
const LETTERS: Record<Locale, { subject: string; text: string }> = {
  en: {
    subject: 'The email of your BookedUp account was changed',
    text: `The email address of your BookedUp account was changed, this one is no longer used to sign in. If it wasn't you, write to us: ${SUPPORT_EMAIL}`,
  },
  ru: {
    subject: 'Почта вашего аккаунта BookedUp изменена',
    text: `Адрес вашего аккаунта BookedUp изменён, этот для входа больше не подходит. Если это сделали не вы, напишите нам: ${SUPPORT_EMAIL}`,
  },
};

export const emailChangedMail = (locale: Locale) => LETTERS[locale];

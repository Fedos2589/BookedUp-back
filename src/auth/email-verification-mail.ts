import type { Locale } from '../account/locale.js';

const LETTERS: Record<Locale, (link: string) => { subject: string; text: string }> = {
  en: (link) => ({
    subject: 'Confirm your email for BookedUp',
    text: `This address was given for an account in BookedUp, the online booking service. Confirm that it is yours, the link works for one day: ${link}\n\nIf it wasn't you, don't open the link.`,
  }),
  ru: (link) => ({
    subject: 'Подтвердите почту для BookedUp',
    text: `Этот адрес указали для аккаунта в BookedUp, сервисе онлайн-записи. Подтвердите, что он ваш, ссылка действует сутки: ${link}\n\nЕсли это были не вы, не нажимайте на ссылку.`,
  }),
};

export const emailVerificationMail = (locale: Locale, link: string) => LETTERS[locale](link);

import { validateEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
};

describe('validateEnv', () => {
  it('applies defaults and coerces the port', () => {
    expect(validateEnv({ ...valid, PORT: '8080' })).toEqual({
      ...valid,
      NODE_ENV: 'development',
      PORT: 8080,
      TRUST_PROXY: 0,
      SESSION_COOKIE_SECURE: true,
      APP_URL: 'http://localhost:5173',
      NOTIFICATIONS_WORKER: true,
      // The board has no password: closed to the network unless someone opens it.
      ADMIN_HOST: '127.0.0.1',
    });
  });

  it('runs the notifications worker unless told not to', () => {
    expect(validateEnv(valid).NOTIFICATIONS_WORKER).toBe(true);
    expect(validateEnv({ ...valid, NOTIFICATIONS_WORKER: 'false' }).NOTIFICATIONS_WORKER).toBe(false);
  });

  it('keeps the session cookie Secure unless told otherwise', () => {
    expect(validateEnv({ ...valid, SESSION_COOKIE_SECURE: 'false' }).SESSION_COOKIE_SECURE).toBe(false);
    expect(validateEnv({ ...valid, SESSION_COOKIE_SECURE: 'true' }).SESSION_COOKIE_SECURE).toBe(true);
    expect(() => validateEnv({ ...valid, SESSION_COOKIE_SECURE: 'no-thanks' })).toThrow(/SESSION_COOKIE_SECURE/);
  });

  it('refuses a session cookie without Secure in production', () => {
    expect(() => validateEnv({ ...valid, NODE_ENV: 'production', SESSION_COOKIE_SECURE: 'false' })).toThrow(
      /SESSION_COOKIE_SECURE/,
    );
  });

  // A deployment without it would hand out invitation links to localhost.
  it('needs APP_URL in production, and defaults it elsewhere', () => {
    expect(() => validateEnv({ ...valid, NODE_ENV: 'production' })).toThrow(/APP_URL/);
    expect(validateEnv({ ...valid, NODE_ENV: 'production', APP_URL: 'https://app.example.com' }).APP_URL).toBe(
      'https://app.example.com',
    );
    expect(validateEnv({ ...valid, NODE_ENV: 'test' }).APP_URL).toBe('http://localhost:5173');
  });

  it('takes the number of trusted proxy hops, never "trust everything"', () => {
    expect(validateEnv({ ...valid, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(() => validateEnv({ ...valid, TRUST_PROXY: 'true' })).toThrow(/TRUST_PROXY/);
    expect(() => validateEnv({ ...valid, TRUST_PROXY: '-1' })).toThrow(/TRUST_PROXY/);
  });

  it('takes the Telegram bot token and username together or not at all', () => {
    expect(validateEnv(valid).TELEGRAM_BOT_TOKEN).toBeUndefined();
    const both = { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_BOT_USERNAME: 'bookedup_bot' };
    expect(validateEnv({ ...valid, ...both })).toMatchObject(both);
    expect(() => validateEnv({ ...valid, TELEGRAM_BOT_TOKEN: '123:abc' })).toThrow(/TELEGRAM_BOT_USERNAME/);
    expect(() => validateEnv({ ...valid, TELEGRAM_BOT_USERNAME: 'bookedup_bot' })).toThrow(/TELEGRAM_BOT_TOKEN/);
  });

  it('wants the Telegram webhook secret in production once the bot token is set', () => {
    const prod = { ...valid, NODE_ENV: 'production', APP_URL: 'https://app.example.com' };
    const bot = { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_BOT_USERNAME: 'bookedup_bot' };
    expect(() => validateEnv({ ...prod, ...bot })).toThrow(/TELEGRAM_WEBHOOK_SECRET/);
    expect(validateEnv({ ...prod, ...bot, TELEGRAM_WEBHOOK_SECRET: 's' }).TELEGRAM_WEBHOOK_SECRET).toBe('s');
    expect(validateEnv(prod).TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect(validateEnv({ ...valid, ...bot }).TELEGRAM_WEBHOOK_SECRET).toBeUndefined();
  });

  it('takes the three VAPID settings together or not at all, the subject a mailto: or https URL', () => {
    const vapid = { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:ops@example.com' };
    expect(validateEnv(valid).VAPID_PUBLIC_KEY).toBeUndefined();
    expect(validateEnv({ ...valid, ...vapid })).toMatchObject(vapid);
    expect(validateEnv({ ...valid, ...vapid, VAPID_SUBJECT: 'https://example.com' }).VAPID_SUBJECT).toBe(
      'https://example.com',
    );
    for (const gone of Object.keys(vapid)) {
      const rest = Object.fromEntries(Object.entries(vapid).filter(([key]) => key !== gone));
      expect(() => validateEnv({ ...valid, ...rest })).toThrow(/VAPID/);
    }
    expect(() => validateEnv({ ...valid, ...vapid, VAPID_SUBJECT: 'ops@example.com' })).toThrow(/VAPID_SUBJECT/);
  });

  it('takes the two email settings together or not at all', () => {
    const email = { RESEND_API_KEY: 're_key', MAIL_FROM: 'BookedUp <no-reply@example.com>' };
    expect(validateEnv(valid).RESEND_API_KEY).toBeUndefined();
    expect(validateEnv({ ...valid, ...email })).toMatchObject(email);
    expect(() => validateEnv({ ...valid, RESEND_API_KEY: 're_key' })).toThrow(/RESEND_API_KEY/);
    expect(() => validateEnv({ ...valid, MAIL_FROM: 'BookedUp <no-reply@example.com>' })).toThrow(/MAIL_FROM/);
  });

  it('takes a sender as an address or as `Name <address>`, and refuses a typo at start', () => {
    const key = { RESEND_API_KEY: 're_key' };
    for (const MAIL_FROM of ['no-reply@example.com', 'BookedUp <no-reply@example.com>'])
      expect(validateEnv({ ...valid, ...key, MAIL_FROM })).toMatchObject({ MAIL_FROM });
    for (const MAIL_FROM of ['BookedUp no-reply@example.com', 'BookedUp <no-reply@example.com', 'BookedUp'])
      expect(() => validateEnv({ ...valid, ...key, MAIL_FROM })).toThrow(/MAIL_FROM/);
  });

  it('takes the two WhatsApp settings together or not at all', () => {
    const whatsapp = { WHATSAPP_TOKEN: 'token', WHATSAPP_PHONE_NUMBER_ID: '1234567890' };
    expect(validateEnv(valid).WHATSAPP_TOKEN).toBeUndefined();
    expect(validateEnv({ ...valid, ...whatsapp })).toMatchObject(whatsapp);
    expect(() => validateEnv({ ...valid, WHATSAPP_TOKEN: 'token' })).toThrow(/WHATSAPP/);
    expect(() => validateEnv({ ...valid, WHATSAPP_PHONE_NUMBER_ID: '1234567890' })).toThrow(/WHATSAPP/);
  });

  const paddle = {
    PADDLE_ENVIRONMENT: 'sandbox',
    PADDLE_API_KEY: 'key',
    PADDLE_CLIENT_TOKEN: 'test_token',
    PADDLE_WEBHOOK_SECRET: 'secret',
    PADDLE_PORTAL_URL: 'https://customer-portal.paddle.com/cpl_1',
    ...Object.fromEntries(
      ['STARTER', 'PRO', 'ADVANCED'].flatMap((plan, p) =>
        ['MONTH', 'YEAR'].map((interval, i) => [`PADDLE_PRICE_${plan}_${interval}`, `pri_${`${p}${i}`.repeat(13)}`]),
      ),
    ),
  };

  it('takes the eleven Paddle settings together or not at all', () => {
    expect(Object.keys(paddle)).toHaveLength(11);
    expect(validateEnv(valid).PADDLE_API_KEY).toBeUndefined();
    expect(validateEnv({ ...valid, ...paddle })).toMatchObject(paddle);
    for (const gone of Object.keys(paddle)) {
      const rest = Object.fromEntries(Object.entries(paddle).filter(([key]) => key !== gone));
      expect(() => validateEnv({ ...valid, ...rest })).toThrow(/PADDLE/);
    }
  });

  // The second plan would be sold as the first one: paid for Advanced, limited as Starter.
  it('refuses one price id standing for two plans', () => {
    const twice = { ...paddle, PADDLE_PRICE_STARTER_MONTH: `pri_${'20'.repeat(13)}` };
    expect(() => validateEnv({ ...valid, ...twice })).toThrow(/price ids must differ/);
  });

  it('refuses a price id that is not a Paddle one', () => {
    expect(() => validateEnv({ ...valid, ...paddle, PADDLE_PRICE_PRO_YEAR: 'pro_1' })).toThrow(/PADDLE_PRICE_PRO_YEAR/);
  });

  it('takes live Paddle only in production', () => {
    const live = { ...valid, ...paddle, PADDLE_ENVIRONMENT: 'production' };
    expect(() => validateEnv(live)).toThrow(/PADDLE_ENVIRONMENT/);
    expect(validateEnv({ ...live, NODE_ENV: 'production', APP_URL: 'https://app.example.com' })).toMatchObject({
      PADDLE_ENVIRONMENT: 'production',
    });
  });

  it('names the missing variable', () => {
    expect(() => validateEnv({ REDIS_URL: valid.REDIS_URL })).toThrow(/DATABASE_URL/);
  });
});

import { z } from 'zod';

const paddlePriceId = z
  .string()
  .regex(/^pri_[a-z\d]{26}$/)
  .optional();

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    DATABASE_URL: z.url(),
    REDIS_URL: z.url(),
    // How many reverse proxies stand in front of the API (nginx, a load balancer): req.ip,
    // and so every rate limit, is read that many hops back in X-Forwarded-For. A count,
    // not "true": trusting every hop lets a client pick its own IP and reset its limits.
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    // `false` only for development over plain HTTP from another host (a phone on the LAN):
    // browsers drop a Secure cookie there, and without Secure it is `sid`, not `__Host-sid`.
    SESSION_COOKIE_SECURE: z.stringbool().default(true),
    // The front's address, for the links the API hands out (an invitation: <APP_URL>/invite/<token>).
    // Required in production; elsewhere it defaults to the Vite dev server (below).
    APP_URL: z.url().optional(),
    // Bull Board's port, apart from the API's. Unset: no board. In production compose publishes it on 127.0.0.1
    // of the host only; look at it through an SSH tunnel (docs/deploy.md).
    ADMIN_PORT: z.coerce.number().int().positive().optional(),
    // The address it listens on. Loopback by default: the board has no password, so it must not be open to the
    // network by a forgotten setting. Compose sets 0.0.0.0 (inside the container, so the published port works).
    ADMIN_HOST: z.string().min(1).max(255).default('127.0.0.1'),
    // Whether this process runs the notifications queue (reminders and sending). One process is enough;
    // tests turn it off.
    NOTIFICATIONS_WORKER: z.stringbool().default(true),
    // Telegram: the bot's token and username (for the t.me link) go together; the webhook secret is
    // checked on every update Telegram sends. Without the token the channel is off.
    TELEGRAM_BOT_TOKEN: z.string().min(1).optional(),
    TELEGRAM_BOT_USERNAME: z.string().min(1).optional(),
    TELEGRAM_WEBHOOK_SECRET: z.string().min(1).optional(),
    // Web Push: the three go together (`npx web-push generate-vapid-keys`); without them the channel is off.
    // The subject tells push services whom to contact: a mailto: or https URL.
    VAPID_PUBLIC_KEY: z.string().min(1).optional(),
    VAPID_PRIVATE_KEY: z.string().min(1).optional(),
    VAPID_SUBJECT: z
      .string()
      .regex(/^(mailto:\S+|https:\/\/\S+)$/)
      .optional(),
    // WhatsApp Cloud API: the access token and the sending number's id go together; without them the channel is off.
    WHATSAPP_TOKEN: z.string().min(1).optional(),
    WHATSAPP_PHONE_NUMBER_ID: z.string().min(1).optional(),
    // Resend (email): the key and the sender go together; without them the channel is off.
    RESEND_API_KEY: z.string().min(1).optional(),
    // `no-reply@example.com` or `BookedUp <no-reply@example.com>`: Resend answers 422 to anything else, so a typo stops the start.
    MAIL_FROM: z
      .string()
      .max(320)
      .regex(/^([^<>@\s][^<>]*<[^<>@\s]+@[^<>@\s]+>|[^<>@\s]+@[^<>@\s]+)$/)
      .optional(),
    // Paddle (subscriptions): all eleven go together; without them billing is off and every business may book. The
    // environment is never defaulted. The client token is public (the front gets it), the key and the secret are not.
    PADDLE_ENVIRONMENT: z.enum(['sandbox', 'production']).optional(),
    PADDLE_API_KEY: z.string().min(1).optional(),
    PADDLE_CLIENT_TOKEN: z.string().min(1).optional(),
    PADDLE_WEBHOOK_SECRET: z.string().min(1).optional(),
    // The account's own portal page, where a customer signs in through a letter; the API does not give it.
    PADDLE_PORTAL_URL: z.url({ protocol: /^https$/ }).optional(),
    PADDLE_PRICE_STARTER_MONTH: paddlePriceId,
    PADDLE_PRICE_STARTER_YEAR: paddlePriceId,
    PADDLE_PRICE_PRO_MONTH: paddlePriceId,
    PADDLE_PRICE_PRO_YEAR: paddlePriceId,
    PADDLE_PRICE_ADVANCED_MONTH: paddlePriceId,
    PADDLE_PRICE_ADVANCED_YEAR: paddlePriceId,
  })
  .refine((env) => env.SESSION_COOKIE_SECURE || env.NODE_ENV !== 'production', {
    path: ['SESSION_COOKIE_SECURE'],
    message: 'must stay true in production',
  })
  .refine((env) => (env.TELEGRAM_BOT_TOKEN === undefined) === (env.TELEGRAM_BOT_USERNAME === undefined), {
    path: ['TELEGRAM_BOT_TOKEN'],
    message: 'TELEGRAM_BOT_TOKEN and TELEGRAM_BOT_USERNAME go together',
  })
  .refine(
    (env) =>
      [env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY, env.VAPID_SUBJECT].filter((v) => v === undefined).length % 3 === 0,
    { path: ['VAPID_PUBLIC_KEY'], message: 'VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT go together' },
  )
  .refine((env) => (env.WHATSAPP_TOKEN === undefined) === (env.WHATSAPP_PHONE_NUMBER_ID === undefined), {
    path: ['WHATSAPP_TOKEN'],
    message: 'WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID go together',
  })
  .refine((env) => (env.RESEND_API_KEY === undefined) === (env.MAIL_FROM === undefined), {
    path: ['RESEND_API_KEY'],
    message: 'RESEND_API_KEY and MAIL_FROM go together',
  })
  .refine(
    (env) => {
      const paddle = Object.entries(env).filter(([key]) => key.startsWith('PADDLE_'));
      return (
        paddle.every(([, value]) => value === undefined) || paddle.filter(([, v]) => v !== undefined).length === 11
      );
    },
    { path: ['PADDLE_API_KEY'], message: 'the eleven PADDLE_* variables go together' },
  )
  // One id under two plans would sell one of them and limit the business as the other (PlanCatalog.planOf).
  .refine(
    (env) => {
      const prices = Object.entries(env).flatMap(([key, v]) => (key.startsWith('PADDLE_PRICE_') && v ? [v] : []));
      return new Set(prices).size === prices.length;
    },
    { path: ['PADDLE_PRICE_STARTER_MONTH'], message: 'the PADDLE_PRICE_* price ids must differ' },
  )
  .refine((env) => env.PADDLE_ENVIRONMENT !== 'production' || env.NODE_ENV === 'production', {
    path: ['PADDLE_ENVIRONMENT'],
    message: 'production only with NODE_ENV=production',
  })
  // Without it the webhook refuses every update: links would be handed out and no chat ever connected.
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' ||
      env.TELEGRAM_BOT_TOKEN === undefined ||
      env.TELEGRAM_WEBHOOK_SECRET !== undefined,
    { path: ['TELEGRAM_WEBHOOK_SECRET'], message: 'must be set in production when TELEGRAM_BOT_TOKEN is set' },
  )
  // A deployment without it would hand out links to localhost without a word.
  .refine((env) => env.APP_URL !== undefined || env.NODE_ENV !== 'production', {
    path: ['APP_URL'],
    message: 'must be set in production',
  })
  .transform(({ APP_URL = 'http://localhost:5173', ...env }) => ({ ...env, APP_URL }));

export type Env = z.infer<typeof envSchema>;

// Parsed once at startup: a bad or missing variable stops the app instead of failing later.
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

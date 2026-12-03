import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { MockInstance } from 'vitest';
import type { App } from 'supertest/types.js';

import { hashRandomToken } from '../src/common/random-token.js';
import { TelegramClient } from '../src/notifications/channels/telegram.client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ensureCardTelegram } from '../src/notifications/client-channels.js';
import { onlineBooking, signUpOwner } from './helpers.js';
import { createTestApp } from './test-app.js';

const SECRET = 'webhook-secret-for-tests';

let app: INestApplication<App>;
let prisma: PrismaService;
let call: MockInstance<TelegramClient['call']>;

beforeAll(async () => {
  process.env.TELEGRAM_BOT_TOKEN = '123:test-token';
  process.env.TELEGRAM_BOT_USERNAME = 'bookedup_test_bot';
  process.env.TELEGRAM_WEBHOOK_SECRET = SECRET;
  app = await createTestApp();
  prisma = app.get(PrismaService);
});

beforeEach(() => {
  call = vi.spyOn(app.get(TelegramClient), 'call').mockResolvedValue({});
});

afterEach(() => call.mockRestore());

afterAll(async () => {
  await app.close();
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_BOT_USERNAME;
  delete process.env.TELEGRAM_WEBHOOK_SECRET;
});

const http = () => request(app.getHttpServer());
const tokenOf = (res: request.Response) => (res.body.url as string).split('start=')[1] ?? '';

// What Telegram sends when someone presses Start on a t.me link.
let updateId = 0;
const start = (token: string, chatId: number, languageCode?: string, username?: string) => ({
  update_id: ++updateId,
  message: {
    message_id: 1,
    text: `/start ${token}`,
    chat: { id: chatId, type: 'private' },
    from: { id: chatId, language_code: languageCode, username },
  },
});

const webhook = (update: unknown, secret: string | null = SECRET) => {
  const req = http().post('/telegram/webhook');
  return (secret === null ? req : req.set('X-Telegram-Bot-Api-Secret-Token', secret)).send(update as object);
};

const replies = () =>
  call.mock.calls.map(([method, body]) => ({ method, ...(body as { chat_id?: number; text?: string }) }));
const chatId = () => Math.floor(Math.random() * 1_000_000_000) + 1;

describe('a Start press with a link token', () => {
  it("an account's token saves the user's chat, replaces an older one, and is used up", async () => {
    const me = await signUpOwner(app);
    const user = await prisma.user.findFirstOrThrow({
      where: { memberships: { some: { businessId: me.business.id } } },
    });
    const [first, second] = [chatId(), chatId()];
    const link = async () => tokenOf(await http().post('/me/telegram-link').set('Cookie', me.cookie).expect(201));

    const token = await link();
    await webhook(start(token, first)).expect(200);
    await webhook(start(await link(), second)).expect(200);

    const channels = await prisma.userChannel.findMany({ where: { userId: user.id, kind: 'TELEGRAM' } });
    expect(channels.map((c) => c.address)).toEqual([String(second)]);
    expect(replies()[0]).toMatchObject({
      method: 'sendMessage',
      chat_id: first,
      text: expect.stringContaining('Connected'),
    });
    expect(await prisma.channelLinkToken.count({ where: { tokenHash: hashRandomToken(token) } })).toBe(0);
  });

  it("a booking's token saves the chat on that booking and writes CHANNEL_ON with the manage link, in the booking's business", async () => {
    const b = await onlineBooking(app);
    const chat = chatId();
    const link = await http().post(`/public/bookings/${b.token}/telegram-link`).send({ locale: 'ru' }).expect(201);

    await webhook(start(tokenOf(link), chat)).expect(200);

    const channel = await prisma.clientChannel.findFirstOrThrow({ where: { appointmentId: b.appointmentId } });
    expect(channel).toMatchObject({
      businessId: b.business.id,
      clientId: b.clientId,
      kind: 'TELEGRAM',
      address: String(chat),
      locale: 'ru',
      disabledAt: null,
    });
    const event = await prisma.notificationEvent.findFirstOrThrow({ where: { channelId: channel.id } });
    expect(event).toMatchObject({
      businessId: b.business.id,
      appointmentId: b.appointmentId,
      kind: 'CHANNEL_ON',
      actorUserId: null,
      processedAt: null,
      payload: { manageLink: `http://localhost:5173/book/${b.business.slug}/manage/${b.token}` },
    });
    // The CHANNEL_ON message itself is the confirmation: no extra reply.
    expect(call).not.toHaveBeenCalled();
  });

  it("keeps the language chosen on the booking's page, whatever the chat speaks", async () => {
    const b = await onlineBooking(app);
    const link = await http().post(`/public/bookings/${b.token}/telegram-link`).send({ locale: 'ru' }).expect(201);

    await webhook(start(tokenOf(link), chatId(), 'en')).expect(200);

    expect((await prisma.clientChannel.findFirstOrThrow({ where: { appointmentId: b.appointmentId } })).locale).toBe(
      'ru',
    );
  });

  it('the same chat opening a second link for one booking is one channel, one event, and an answer', async () => {
    const b = await onlineBooking(app);
    const chat = chatId();
    for (const _ of [1, 2]) {
      const link = await http().post(`/public/bookings/${b.token}/telegram-link`).send({ locale: 'en' }).expect(201);
      await webhook(start(tokenOf(link), chat)).expect(200);
    }

    // The first press is answered by the CHANNEL_ON message, the second one by the bot itself.
    expect(replies()).toEqual([{ method: 'sendMessage', chat_id: chat, text: expect.stringContaining('Connected') }]);
    expect(await prisma.clientChannel.count({ where: { appointmentId: b.appointmentId } })).toBe(1);
    expect(
      await prisma.notificationEvent.count({ where: { appointmentId: b.appointmentId, kind: 'CHANNEL_ON' } }),
    ).toBe(1);
  });

  it('a used token gets «expired» and changes nothing', async () => {
    const b = await onlineBooking(app);
    const link = await http().post(`/public/bookings/${b.token}/telegram-link`).send({ locale: 'en' }).expect(201);
    const token = tokenOf(link);
    await webhook(start(token, chatId())).expect(200);
    call.mockClear();

    const again = chatId();
    await webhook(start(token, again)).expect(200);

    expect(replies()).toEqual([{ method: 'sendMessage', chat_id: again, text: expect.stringContaining('expired') }]);
    expect(await prisma.clientChannel.count({ where: { appointmentId: b.appointmentId } })).toBe(1);
  });

  it('an expired token is not used', async () => {
    const me = await signUpOwner(app);
    const user = await prisma.user.findFirstOrThrow({
      where: { memberships: { some: { businessId: me.business.id } } },
    });
    const token = tokenOf(await http().post('/me/telegram-link').set('Cookie', me.cookie).expect(201));
    await prisma.channelLinkToken.update({
      where: { tokenHash: hashRandomToken(token) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    await webhook(start(token, chatId(), 'ru')).expect(200);

    expect(await prisma.userChannel.count({ where: { userId: user.id } })).toBe(0);
    expect(replies()).toEqual([
      { method: 'sendMessage', chat_id: expect.any(Number), text: expect.stringContaining('истекла') },
    ]);
  });

  it('an unknown token gets «expired»', async () => {
    await webhook(start('x'.repeat(43), chatId())).expect(200);
    expect(replies()).toHaveLength(1);
    expect(replies()[0]?.text).toContain('expired');
  });
});

describe('a link token whose booking has changed or whose chat comes back', () => {
  it('is not used for a booking cancelled after the link was given', async () => {
    const b = await onlineBooking(app);
    const link = await http().post(`/public/bookings/${b.token}/telegram-link`).send({ locale: 'en' }).expect(201);
    await prisma.appointment.update({ where: { id: b.appointmentId }, data: { status: 'CANCELLED' } });

    const chat = chatId();
    await webhook(start(tokenOf(link), chat)).expect(200);

    expect(replies()).toEqual([{ method: 'sendMessage', chat_id: chat, text: expect.stringContaining('expired') }]);
    expect(await prisma.clientChannel.count({ where: { appointmentId: b.appointmentId } })).toBe(0);
    expect(await prisma.notificationEvent.count({ where: { appointmentId: b.appointmentId } })).toBe(0);
  });

  it('two Start presses at once for one booking and chat are one channel and one event', async () => {
    const b = await onlineBooking(app);
    const chat = chatId();
    const links = await Promise.all(
      [1, 2].map(() => http().post(`/public/bookings/${b.token}/telegram-link`).send({ locale: 'en' }).expect(201)),
    );

    await Promise.all(links.map((link) => webhook(start(tokenOf(link), chat)).expect(200)));

    expect(await prisma.clientChannel.count({ where: { appointmentId: b.appointmentId } })).toBe(1);
    expect(
      await prisma.notificationEvent.count({ where: { appointmentId: b.appointmentId, kind: 'CHANNEL_ON' } }),
    ).toBe(1);
  });

  it("switches the chat's other bookings in this business on again, and no other business's", async () => {
    const a = await onlineBooking(app);
    const other = await onlineBooking(app);
    const chat = chatId();
    const connect = async (b: typeof a) => {
      const link = await http().post(`/public/bookings/${b.token}/telegram-link`).send({ locale: 'en' }).expect(201);
      await webhook(start(tokenOf(link), chat)).expect(200);
    };
    // The same chat on a booking of another business too; `a` has a second booking of the same client.
    const second = await prisma.appointment.create({
      data: {
        businessId: a.business.id,
        clientId: a.clientId,
        staffId: (await prisma.appointment.findFirstOrThrow({ where: { id: a.appointmentId } })).staffId,
        startsAt: new Date(Date.now() + 2 * 86_400_000),
        endsAt: new Date(Date.now() + 2 * 86_400_000 + 3600_000),
        clientName: 'Vera',
        clientPhone: '+79991234567',
        manageTokenHash: hashRandomToken('second-booking-token'),
      },
    });
    await prisma.clientChannel.create({
      data: {
        businessId: a.business.id,
        clientId: a.clientId,
        appointmentId: second.id,
        kind: 'TELEGRAM',
        address: String(chat),
        locale: 'en',
        disabledAt: new Date(),
      },
    });
    await connect(other);
    await prisma.clientChannel.updateMany({ where: { address: String(chat) }, data: { disabledAt: new Date() } });

    await connect(a);

    const state = async (appointmentId: string) =>
      (await prisma.clientChannel.findFirstOrThrow({ where: { appointmentId } })).disabledAt === null;
    expect(await state(a.appointmentId)).toBe(true);
    expect(await state(second.id)).toBe(true);
    expect(await state(other.appointmentId)).toBe(false);
  });
});

describe('POST /telegram/webhook', () => {
  it('is 401 without the secret or with another one, and handles nothing then', async () => {
    const me = await signUpOwner(app);
    const token = tokenOf(await http().post('/me/telegram-link').set('Cookie', me.cookie).expect(201));

    await webhook(start(token, chatId()), null).expect(401);
    await webhook(start(token, chatId()), 'wrong').expect(401);

    expect(call).not.toHaveBeenCalled();
    expect(await prisma.channelLinkToken.count({ where: { tokenHash: hashRandomToken(token) } })).toBe(1);
  });

  it('is 200 for what is not a Start with a token, and for a reply that fails', async () => {
    await webhook({ update_id: 1, message: { text: 'hello', chat: { id: 1 } } }).expect(200);
    await webhook({ update_id: 2, edited_message: { text: '/start abc', chat: { id: 1 } } }).expect(200);
    await webhook({}).expect(200);
    expect(call).not.toHaveBeenCalled();

    call.mockRejectedValue(new Error('Telegram: Forbidden (403)'));
    await webhook(start('x'.repeat(43), chatId())).expect(200);
  });
});

describe("the chat's Telegram @username", () => {
  const press = async (b: Awaited<ReturnType<typeof onlineBooking>>, chat: number, username?: string) => {
    const link = await http().post(`/public/bookings/${b.token}/telegram-link`).send({ locale: 'en' }).expect(201);
    await webhook(start(tokenOf(link), chat, undefined, username)).expect(200);
  };
  const usernames = async (businessId: string, address: string) =>
    (await prisma.clientChannel.findMany({ where: { businessId, kind: 'TELEGRAM', address } })).map((c) => c.username);

  it('is stored from Start, and replaced or dropped when the same booking presses Start again', async () => {
    const b = await onlineBooking(app);
    const chat = chatId();

    await press(b, chat, 'ira_q');
    expect(await usernames(b.business.id, String(chat))).toEqual(['ira_q']);

    await press(b, chat, 'ira_new');
    expect(await usernames(b.business.id, String(chat))).toEqual(['ira_new']);

    await press(b, chat);
    expect(await usernames(b.business.id, String(chat))).toEqual([null]);
  });

  it('is updated on every row of the chat in the business, not only the booking pressed, and not in another business', async () => {
    const b = await onlineBooking(app);
    const chat = chatId();
    await press(b, chat, 'old');
    // A second row of the same chat on the same card (as another booking would write), and the same chat
    // in another business.
    await prisma.clientChannel.create({
      data: {
        businessId: b.business.id,
        clientId: b.clientId,
        kind: 'TELEGRAM',
        address: String(chat),
        locale: 'en',
        username: 'old',
      },
    });
    const elsewhere = await onlineBooking(app);
    await press(elsewhere, chat, 'theirs');

    await press(b, chat, 'new');

    expect(await usernames(b.business.id, String(chat))).toEqual(['new', 'new']);
    expect(await usernames(elsewhere.business.id, String(chat))).toEqual(['theirs']);
  });

  it("is kept on the card's own row that a sign-in adds for the same chat", async () => {
    const b = await onlineBooking(app);
    const chat = chatId();
    await press(b, chat, 'ira_q');

    await prisma.$transaction((tx) =>
      ensureCardTelegram(tx, { businessId: b.business.id, clientId: b.clientId, chatId: String(chat), locale: 'en' }),
    );

    const card = await prisma.clientChannel.findFirstOrThrow({ where: { clientId: b.clientId, appointmentId: null } });
    expect(card.username).toBe('ira_q');
  });

  it('does not stop the connection when Telegram sends a username we cannot keep', async () => {
    const b = await onlineBooking(app);
    const chat = chatId();

    await press(b, chat, 'x'.repeat(40));

    expect(await usernames(b.business.id, String(chat))).toEqual([null]);
  });
});

import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Prisma } from '../generated/prisma/client.js';
import type { MoveInput } from '../appointments/appointments.schema.js';
import {
  AppointmentsService,
  type Booked,
  isNotFree,
  notFree,
  type Once,
  statusConflict,
} from '../appointments/appointments.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { ClientsService } from '../clients/clients.service.js';
import { BillingService } from '../billing/billing.service.js';
import { newRandomToken, hashRandomToken } from '../common/random-token.js';
import type { Env } from '../config/env.js';
import type { Locale } from '../account/locale.js';
import { ChannelRegistry } from '../notifications/channels/channel-registry.js';
import type { ClientSession } from '../client-session/client-sessions.service.js';
import { ensureCardTelegram, switchClientChannelOff } from '../notifications/client-channels.js';
import { ClientNotificationsService } from '../notifications/client-notifications.service.js';
import { ClientEmailService } from '../notifications/client-email.service.js';
import { ClientPushService } from '../notifications/client-push.service.js';
import { ClientWhatsappService } from '../notifications/client-whatsapp.service.js';
import type { EmailOnInput } from '../notifications/email.schema.js';
import type { PushOnInput } from '../notifications/push.schema.js';
import { LinkTokensService } from '../notifications/link-tokens.service.js';
import type { TelegramLinkDto } from '../notifications/link.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { addDays, dateOfWall, startOfDay, wallAt } from '../schedule/local-time.js';
import { holdsTime } from '../schedule/live-bookings.js';
import { ScheduleService } from '../schedule/schedule.service.js';
import type { PublicSlotsQuery, SlotDto } from '../schedule/schedule.schema.js';
import { isTooFar, lastBookableDay, MAX_DAYS_AHEAD } from './booking-horizon.js';
import { orderMasters } from './pick-master.js';
import { canChange } from './can-change.js';
import { manageLink } from './manage-token.js';
import type {
  BusinessManifestDto,
  ManagedBookingDto,
  MyBookingDto,
  MyBookingsDto,
  PublicBookingInput,
  PublicBookingResult,
  PublicBusinessDto,
} from './public-booking.schema.js';

// Bookings to come that hold time (not cancelled) that one phone may have at a business.
const MAX_AHEAD = 15;

const tooFar = () =>
  new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    message: `Not more than ${MAX_DAYS_AHEAD} days ahead`,
    code: 'tooFar',
  });

const myBookingSelect = {
  id: true,
  clientName: true,
  staffId: true,
  startsAt: true,
  endsAt: true,
  status: true,
  groupId: true,
  oneOffSessionId: true,
  staff: { select: { name: true } },
  group: { select: { title: true } },
  oneOffSession: { select: { title: true } },
} satisfies Prisma.AppointmentSelect;

const toMyBooking = (
  row: Prisma.AppointmentGetPayload<{ select: typeof myBookingSelect }>,
  now: Date,
): MyBookingDto => ({
  id: row.id,
  clientName: row.clientName,
  staffId: row.staffId,
  staffName: row.staff.name,
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt.toISOString(),
  title: row.group?.title ?? row.oneOffSession?.title ?? null,
  status: row.status,
  groupId: row.groupId,
  oneOffSessionId: row.oneOffSessionId,
  canChange: canChange(row, now),
});

// What a visitor does without signing in. The slug is turned into the business's id once per
// request; every query after it carries that id.
@Injectable()
export class PublicBookingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly schedule: ScheduleService,
    private readonly appointments: AppointmentsService,
    private readonly idempotency: IdempotencyService,
    private readonly clients: ClientsService,
    private readonly linkTokens: LinkTokensService,
    private readonly push: ClientPushService,
    private readonly whatsapp: ClientWhatsappService,
    private readonly email: ClientEmailService,
    private readonly notifications: ClientNotificationsService,
    private readonly channels: ChannelRegistry,
    private readonly config: ConfigService<Env, true>,
    private readonly billing: BillingService,
  ) {}

  private assertNotTooFar(timeZone: string, { startsAt }: MoveInput, now: Date): void {
    if (isTooFar(timeZone, startsAt, now)) throw tooFar();
  }

  private async businessOf(slug: string): Promise<{ id: string; timeZone: string }> {
    const business = await this.prisma.business.findUnique({ where: { slug }, select: { id: true, timeZone: true } });
    if (!business) throw new NotFoundException();
    return business;
  }

  async businessIdOf(slug: string): Promise<string> {
    return (await this.businessOf(slug)).id;
  }

  async business(slug: string): Promise<PublicBusinessDto> {
    const business = await this.prisma.business.findUnique({
      where: { slug },
      select: {
        id: true,
        name: true,
        timeZone: true,
        phone: true,
        telegram: true,
        staff: {
          where: { archivedAt: null },
          select: { id: true, name: true, scheduleMode: true },
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!business) throw new NotFoundException();
    const { canBook } = await this.billing.accessOf(business.id, new Date());
    return {
      name: business.name,
      slug,
      timeZone: business.timeZone,
      phone: business.phone,
      telegramUsername: business.telegram,
      channels: this.channels.available(),
      pushKey: this.channels.pushKey(),
      masters: business.staff,
      maxDaysAhead: MAX_DAYS_AHEAD,
      clientSignIn: this.channels.isOn('TELEGRAM'), // the bot's token and username go together (env.ts)
      bookingOpen: canBook,
    };
  }

  // Colors and icons are copied from BookedUp-front vite.config.ts (VitePWA manifest); the icons are
  // absolute because this file is served under /api. Only the name, scope and start_url are the business's.
  async manifest(slug: string): Promise<BusinessManifestDto> {
    const business = await this.prisma.business.findUnique({ where: { slug }, select: { name: true } });
    if (!business) throw new NotFoundException();
    const { name } = business;
    const page = `/book/${slug}`;
    return {
      id: page,
      name,
      short_name: Array.from(name).slice(0, 12).join(''),
      start_url: page,
      scope: page,
      display: 'standalone',
      background_color: '#ffffff',
      theme_color: '#ffffff',
      icons: [
        { src: '/pwa-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/pwa-512.png', sizes: '512x512', type: 'image/png' },
        { src: '/pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    };
  }

  // What can still be booked, counts but no clients. A staffId of another business is filtered
  // out with the business's id, so it matches nothing.
  async slots(slug: string, query: PublicSlotsQuery): Promise<SlotDto[]> {
    const { id: businessId, timeZone } = await this.businessOf(slug);
    const now = new Date();
    // Days past the horizon are not asked for, so they are not built only to be thrown away.
    const last = lastBookableDay(timeZone, now);
    if (query.from > last) return [];
    return this.schedule.slots(businessId, { ...query, to: query.to < last ? query.to : last }, now);
  }

  // Books a slot for the signed-in client: their confirmed phone (never one from the body) and the name typed.
  // The master asked for, or without one, the first free master in `orderMasters` order (one who gets taken
  // meanwhile is skipped). The answer is the same for a phone the business knows and for a new one. The limit
  // is counted in the booking's transaction, on the locked client, so two parallel bookings can't both pass it.
  // With a key, a repeat from the same phone gets the first answer (IdempotencyService). The link is not part of
  // what is kept: a token is only stored as a hash, so a repeat makes its own token and the booking takes it over
  // (the link of the first answer stops working). The phone is part of what the repeat is compared by, so someone
  // else's phone with the same key and body gets 422, not this booking.
  async book(
    slug: string,
    { staffId, ...input }: PublicBookingInput,
    client: ClientSession,
    idempotencyKey?: string,
  ): Promise<PublicBookingResult> {
    const { id: businessId, timeZone } = await this.businessOf(slug);
    const now = new Date();
    const token = newRandomToken();
    const once = idempotencyKey
      ? { key: idempotencyKey, body: { route: 'public', ...input, staffId, phone: client.phone } }
      : undefined;
    // A repeat is answered first: the slot its first request took is no longer free for the search below.
    const first = once && (await this.idempotency.replayOf<Booked>(businessId, once.key, once.body));
    // Before the search: a closed business looks for no free master. The gate inside the booking stays.
    if (!first) await this.billing.assertCanBook(businessId, now);
    if (!first && isTooFar(timeZone, input.startsAt, now)) throw tooFar();
    const masters = first ? [] : staffId ? [staffId] : await this.freeMasters(businessId, timeZone, input, now);
    const attempt = (master: string) =>
      this.bookWith(businessId, { ...input, staffId: master }, client, token, now, once);
    let booked: Booked | undefined = first;
    for (const master of masters) {
      try {
        booked = await attempt(master);
        break;
      } catch (error) {
        if (!isNotFree(error)) throw error;
      }
    }
    // The first request may have committed between the look at the key and the search for a master.
    if (!booked && once) booked = await this.idempotency.replayOf<Booked>(businessId, once.key, once.body);
    if (!booked) throw notFree();
    const { appointment, title } = booked;
    if (once) await this.takeOver(businessId, appointment.id, token);
    const staff = await this.prisma.staff.findFirstOrThrow({
      where: { id: appointment.staffId, businessId },
      select: { name: true },
    });
    return {
      booking: {
        id: appointment.id,
        staffId: appointment.staffId,
        staffName: staff.name,
        startsAt: appointment.startsAt,
        endsAt: appointment.endsAt,
        title,
        groupId: appointment.groupId,
        oneOffSessionId: appointment.oneOffSessionId,
      },
      phone: client.phone,
      manageLink: manageLink(this.config.get('APP_URL', { infer: true }), slug, token),
    };
  }

  // The link this response carries is the one that works: a repeat's answer comes from the stored one, whose
  // booking has the first request's token hash. For a first answer the hash is already this token's: nothing changes.
  private async takeOver(businessId: string, id: string, token: string): Promise<void> {
    const manageTokenHash = hashRandomToken(token);
    await this.prisma.appointment.updateMany({
      where: { id, businessId, NOT: { manageTokenHash } },
      data: { manageTokenHash },
    });
  }

  // The bookings the session's phone may act on at this business: its own and its dependents' (clients whose
  // guardian has this phone). One place for «whose», so the list and the by-id routes can't differ.
  private ownedBy(businessId: string, phone: string) {
    return { businessId, client: { OR: [{ phone }, { guardian: { phone } }] } };
  }

  // What the signed-in phone has coming here: its own bookings and its dependents', that hold time and haven't
  // ended. Always this slug's business.
  async myBookings(slug: string, { phone }: ClientSession): Promise<MyBookingsDto> {
    const businessId = await this.businessIdOf(slug);
    const now = new Date();
    const rows = await this.prisma.appointment.findMany({
      where: { ...this.ownedBy(businessId, phone), ...holdsTime, endsAt: { gt: now } },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      select: myBookingSelect,
    });
    return { bookings: rows.map((row) => toMyBooking(row, now)) };
  }

  // The booking `id` if it is the session's phone's at this slug's business; 404 otherwise, the same as a
  // missing one, so an id of someone else's says nothing.
  private async ownBooking(
    slug: string,
    id: string,
    { phone }: ClientSession,
  ): Promise<{ businessId: string; timeZone: string }> {
    const { id: businessId, timeZone } = await this.businessOf(slug);
    const found = await this.prisma.appointment.findFirst({
      where: { id, ...this.ownedBy(businessId, phone) },
      select: { id: true },
    });
    if (!found) throw new NotFoundException();
    return { businessId, timeZone };
  }

  private async myBooking(businessId: string, id: string, now: Date): Promise<MyBookingDto> {
    const row = await this.prisma.appointment.findFirstOrThrow({
      where: { id, businessId },
      select: myBookingSelect,
    });
    return toMyBooking(row, now);
  }

  async cancelMine(slug: string, id: string, client: ClientSession): Promise<MyBookingDto> {
    const now = new Date();
    const { businessId } = await this.ownBooking(slug, id, client);
    await this.appointments.cancelOnline(businessId, id, now);
    return this.myBooking(businessId, id, now);
  }

  async moveMine(slug: string, id: string, input: MoveInput, client: ClientSession): Promise<MyBookingDto> {
    const now = new Date();
    const { businessId, timeZone } = await this.ownBooking(slug, id, client);
    this.assertNotTooFar(timeZone, input, now);
    await this.appointments.moveOnline(businessId, id, input, now);
    return this.myBooking(businessId, id, now);
  }

  // The booking the token belongs to, with the business it is in; every later query carries that id.
  private async managedBy(token: string, now: Date): Promise<ManagedBookingDto> {
    return this.managedAt(await this.idsOf(token), now);
  }

  private async managedAt(found: { id: string; businessId: string }, now: Date): Promise<ManagedBookingDto> {
    const row = await this.prisma.appointment.findFirstOrThrow({
      where: { id: found.id, businessId: found.businessId },
      select: {
        startsAt: true,
        endsAt: true,
        status: true,
        clientId: true,
        client: { select: { guardianId: true } },
        staffId: true,
        groupId: true,
        oneOffSessionId: true,
        staff: { select: { name: true } },
        group: { select: { title: true } },
        oneOffSession: { select: { title: true } },
        business: { select: { name: true, slug: true, timeZone: true, phone: true, telegram: true } },
      },
    });
    const { telegram, ...business } = row.business;
    return {
      business: { ...business, telegramUsername: telegram },
      booking: {
        staffId: row.staffId,
        staffName: row.staff.name,
        startsAt: row.startsAt.toISOString(),
        endsAt: row.endsAt.toISOString(),
        title: row.group?.title ?? row.oneOffSession?.title ?? null,
        status: row.status,
        groupId: row.groupId,
        oneOffSessionId: row.oneOffSessionId,
      },
      canChange: canChange(row, now),
      notifications: await this.notifications.of({ ...found, ...row }),
    };
  }

  async managed(token: string): Promise<ManagedBookingDto> {
    return this.managedBy(token, new Date());
  }

  // A link that connects the booker's Telegram to this booking, while the booking can still change.
  async telegramLink(token: string, locale: Locale): Promise<TelegramLinkDto> {
    const found = await this.idsOf(token);
    const managed = await this.managedAt(found, new Date());
    if (!managed.canChange) throw statusConflict('badTransition', 'The booking can no longer change');
    return this.linkTokens.issue(
      {
        businessId: found.businessId,
        appointmentId: found.id,
        manageLink: manageLink(this.config.get('APP_URL', { infer: true }), managed.business.slug, token),
      },
      locale,
    );
  }

  // The booker's browser takes pushes for this booking, while it can still change. The same subscription twice
  // is one channel; one that was switched off comes back on.
  async pushOn(token: string, { subscription, locale }: PushOnInput): Promise<void> {
    this.push.assertOn();
    const { id, businessId, slug } = await this.idsOf(token);
    await this.push.turnOn(
      { id, businessId },
      subscription,
      locale,
      manageLink(this.config.get('APP_URL', { infer: true }), slug, token),
    );
  }

  // Only this booking's subscription: another booking's, with the same endpoint, is not touched.
  async pushOff(token: string, endpoint: string): Promise<void> {
    const { id, businessId } = await this.idsOf(token);
    await this.push.turnOff(businessId, id, endpoint, new Date());
  }

  // The booker's WhatsApp takes messages for every booking of their phone, while this one can still change.
  async whatsappOn(token: string, locale: Locale): Promise<void> {
    this.whatsapp.assertOn();
    const { id, businessId, slug } = await this.idsOf(token);
    await this.whatsapp.turnOn(
      { id, businessId },
      locale,
      manageLink(this.config.get('APP_URL', { infer: true }), slug, token),
    );
  }

  async telegramOff(token: string): Promise<void> {
    await switchClientChannelOff(this.prisma, await this.idsOf(token), 'TELEGRAM', new Date());
  }

  async whatsappOff(token: string): Promise<void> {
    await this.whatsapp.turnOff(await this.idsOf(token), new Date());
  }

  // The booker's email takes this booking's messages only; a new address replaces the old one.
  async emailOn(token: string, { email, locale }: EmailOnInput): Promise<void> {
    this.email.assertOn();
    const { id, businessId, slug } = await this.idsOf(token);
    await this.email.turnOn(
      { id, businessId },
      email,
      locale,
      manageLink(this.config.get('APP_URL', { infer: true }), slug, token),
    );
  }

  async emailOff(token: string): Promise<void> {
    const { id, businessId } = await this.idsOf(token);
    await this.email.turnOff(businessId, id, new Date());
  }

  // The booking's ids, and its business's slug (the manage link needs it).
  private async idsOf(token: string): Promise<{ id: string; businessId: string; slug: string; timeZone: string }> {
    const found = await this.prisma.appointment.findUnique({
      where: { manageTokenHash: hashRandomToken(token) },
      select: { id: true, businessId: true, business: { select: { slug: true, timeZone: true } } },
    });
    if (!found) throw new NotFoundException();
    return { id: found.id, businessId: found.businessId, slug: found.business.slug, timeZone: found.business.timeZone };
  }

  async cancel(token: string): Promise<ManagedBookingDto> {
    const now = new Date();
    const { id, businessId } = await this.idsOf(token);
    await this.appointments.cancelOnline(businessId, id, now);
    return this.managedBy(token, now);
  }

  // Another slot, the same master's unless `staffId` says otherwise; the checks are booking's.
  async move(token: string, input: MoveInput): Promise<ManagedBookingDto> {
    const now = new Date();
    const { id, businessId, timeZone } = await this.idsOf(token);
    this.assertNotTooFar(timeZone, input, now);
    await this.appointments.moveOnline(businessId, id, input, now);
    return this.managedBy(token, now);
  }

  private bookWith(
    businessId: string,
    input: Omit<PublicBookingInput, 'staffId'> & { staffId: string },
    client: ClientSession,
    token: string,
    now: Date,
    once?: Once,
  ) {
    return this.appointments.bookOnline(
      businessId,
      { ...input, manageTokenHash: hashRandomToken(token) },
      now,
      async (tx) => {
        const who = await this.clients.resolveByPhone(tx, businessId, { name: input.name, phone: client.phone });
        const ahead = await tx.appointment.count({
          where: { businessId, clientId: who.clientId, ...holdsTime, startsAt: { gt: now } },
        });
        if (ahead >= MAX_AHEAD) {
          throw new ConflictException({
            statusCode: 409,
            error: 'Conflict',
            message: 'Too many bookings to come for this phone',
            code: 'tooManyBookings',
          });
        }
        await ensureCardTelegram(tx, {
          businessId,
          clientId: who.clientId,
          chatId: client.chatId,
          locale: client.locale,
        });
        return who;
      },
      once,
    );
  }

  // The masters with an hours slot of exactly this time free now, the one to try first at the head.
  private async freeMasters(
    businessId: string,
    timeZone: string,
    { startsAt, endsAt }: { startsAt: Date; endsAt: Date },
    now: Date,
  ): Promise<string[]> {
    const date = dateOfWall(wallAt(timeZone, startsAt.getTime()));
    const slots = await this.schedule.slots(businessId, { from: date, to: date }, now);
    const free = slots.filter(
      (slot) =>
        !slot.groupId &&
        !slot.oneOffSessionId &&
        slot.startsAt === startsAt.toISOString() &&
        slot.endsAt === endsAt.toISOString(),
    );
    if (free.length === 0) return [];
    const staffIds = free.map((slot) => slot.staffId);
    const dayStart = new Date(startOfDay(timeZone, date));
    const dayEnd = new Date(startOfDay(timeZone, addDays(date, 1)));
    const [staff, counts] = await Promise.all([
      this.prisma.staff.findMany({ where: { businessId, id: { in: staffIds } }, select: { id: true, name: true } }),
      this.prisma.appointment.groupBy({
        by: ['staffId'],
        where: { businessId, staffId: { in: staffIds }, ...holdsTime, startsAt: { gte: dayStart, lt: dayEnd } },
        _count: true,
      }),
    ]);
    const bookings = new Map(counts.map((row) => [row.staffId, row._count]));
    return orderMasters(staff.map(({ id, name }) => ({ staffId: id, name, bookings: bookings.get(id) ?? 0 })));
  }
}

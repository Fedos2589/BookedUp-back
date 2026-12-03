import type { Prisma, ChannelKind } from '../generated/prisma/client.js';
import { cardsOf } from './booking-cards.js';

export type ClientChannelOn = {
  businessId: string;
  appointment: { id: string; clientId: string; startsAt: Date };
  // The client's card the channel hangs on, when it is not the booking's: a WhatsApp number belongs to the
  // card (or the guardian's), not to one booking. Unset, the channel is the booking's own.
  card?: string;
  kind: ChannelKind;
  address: string;
  // The Telegram @username, when the person has one: kept as Telegram last said.
  username?: string;
  // A push subscription's keys.
  keys?: { p256dh: string; auth: string };
  locale: string;
  // The booking's private link, repeated in the first message and wiped once it is out (decision 5).
  manageLink: string;
};

// Turns a channel on for one booking, in the caller's transaction, and queues its first message.
// New, or switched off and now on again: the row is written and a CHANNEL_ON event follows. Already
// on: nothing changes, and false comes back. One statement, so two requests at once are one channel.
export async function turnClientChannelOn(tx: Prisma.TransactionClient, on: ClientChannelOn): Promise<boolean> {
  const { businessId, appointment, kind, address } = on;
  const clientId = on.card ?? appointment.clientId;
  const appointmentId = on.card === undefined ? appointment.id : null;
  const [channel] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO client_channels (business_id, client_id, appointment_id, kind, address, keys, locale, username)
    VALUES (${businessId}::uuid, ${clientId}::uuid, ${appointmentId}::uuid,
            ${kind}::"ChannelKind", ${address}, ${on.keys === undefined ? null : JSON.stringify(on.keys)}::jsonb,
            ${on.locale}, ${on.username ?? null})
    ON CONFLICT (business_id, client_id, kind, address, appointment_id)
    DO UPDATE SET disabled_at = NULL, opted_out_at = NULL, locale = EXCLUDED.locale, keys = EXCLUDED.keys,
                  username = EXCLUDED.username
    WHERE client_channels.disabled_at IS NOT NULL
    RETURNING id`;
  // Already on: a push subscription may have a new key (the same endpoint, re-subscribed), no new event.
  if (!channel && on.keys !== undefined) {
    await tx.clientChannel.updateMany({
      where: { businessId, appointmentId, clientId, kind, address },
      data: { keys: on.keys },
    });
  }
  // A chat that never worked answers again: the other bookings of this business it was switched off for hear
  // it too (the dispatcher switches off every channel with an address that never worked). Telegram only: a
  // gone push endpoint never comes back, and a WhatsApp number the client switched off (or whose card changed its
  // phone) stays off, whoever turns the number on. So does a Telegram the client switched off themselves
  // (`opted_out_at`): a new booking on the same chat is no «yes» to the old ones.
  if (kind === 'TELEGRAM') {
    await tx.clientChannel.updateMany({
      where: { businessId, kind, address, disabledAt: { not: null }, optedOutAt: null },
      data: { disabledAt: null },
    });
    // The @username belongs to the chat, not to one booking: every row of it in this business says what
    // Telegram said last, whichever one the card reads.
    await tx.clientChannel.updateMany({
      where: { businessId, kind, address },
      data: { username: on.username ?? null },
    });
  }
  if (!channel) return false;
  await tx.notificationEvent.create({
    data: {
      businessId,
      appointmentId: appointment.id,
      kind: 'CHANNEL_ON',
      actorUserId: null,
      startsAt: appointment.startsAt,
      channelId: channel.id,
      payload: { manageLink: on.manageLink },
    },
  });
  return true;
}

// The client switched a kind off from a booking's link: every row of it the booking's client and their guardian
// have, on the card and on any booking (a chat on several bookings is one «no»), so nothing keeps writing to
// them. Never deletes: events and deliveries hang on the rows. Marked as the client's own doing (`opted_out_at`),
// which no later booking on the same address undoes, also on a row the dispatcher had already switched off.
export async function switchClientChannelOff(
  db: Pick<Prisma.TransactionClient, 'appointment' | 'clientChannel'>,
  booking: { businessId: string; id: string },
  kind: ChannelKind,
  now: Date,
): Promise<void> {
  const { businessId, id } = booking;
  const appointment = await db.appointment.findFirstOrThrow({
    where: { id, businessId },
    select: { clientId: true, client: { select: { guardianId: true } } },
  });
  await db.clientChannel.updateMany({
    where: { businessId, kind, clientId: { in: cardsOf(appointment) }, optedOutAt: null },
    data: { disabledAt: now, optedOutAt: now },
  });
}

// A client's confirmed Telegram chat joins their card (D8), in the booking's transaction and before its BOOKED
// event, so the confirmation reaches it. A row the client switched off (`opted_out_at`) is left as it is: a
// new booking is no «yes» to the old «no». One the dispatcher gave up on (`disabled_at` alone) comes back on:
// the sign-in has just shown the chat alive. A row already on stays untouched (its language too). No
// CHANNEL_ON event: the booking's own messages are the first ones. The row takes the @username the chat has
// on its other rows in this business.
export async function ensureCardTelegram(
  tx: Prisma.TransactionClient,
  card: { businessId: string; clientId: string; chatId: string; locale: string },
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO client_channels (business_id, client_id, appointment_id, kind, address, locale, username)
    VALUES (${card.businessId}::uuid, ${card.clientId}::uuid, NULL, 'TELEGRAM'::"ChannelKind", ${card.chatId}, ${card.locale},
            (SELECT username FROM client_channels
              WHERE business_id = ${card.businessId}::uuid AND kind = 'TELEGRAM' AND address = ${card.chatId}
                AND username IS NOT NULL
              ORDER BY created_at DESC LIMIT 1))
    ON CONFLICT (business_id, client_id, kind, address, appointment_id)
    DO UPDATE SET disabled_at = NULL
    WHERE client_channels.disabled_at IS NOT NULL AND client_channels.opted_out_at IS NULL`;
}

import { sql } from "drizzle-orm";
import { fromDrizzle } from "pg-boss";
import type { Tx } from "@/db/client";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { enqueue } from "@/lib/jobs/enqueue";
import { sealEmail } from "@/lib/jobs/queues";
import { errorSummary, logger } from "@/lib/logger";
import { type BookingEmailEvent, buildBookingEmails } from "./notifications";
import type { AttendeeRow, BookingDetails, BookingRow } from "./service";

/**
 * Queues booking emails after the booking transaction committed. A queueing failure must not
 * turn a successful booking into an error for the booker, so it is logged instead of thrown.
 */
export async function sendBookingEmails(event: BookingEmailEvent, now = Date.now()): Promise<void> {
  const env = getEnv();
  const cipher = cipherFromEnv(env);
  let emails;
  try {
    emails = buildBookingEmails(event, env.APP_URL, now);
  } catch (error) {
    logger.error("booking.email_build_failed", { bookingId: event.details.booking.id, ...errorSummary(error) });
    return;
  }
  // One bad recipient (e.g. an invalid address or oversized field) must not silence the others.
  for (const email of emails) {
    try {
      await enqueue("emailSend", sealEmail(cipher, email));
    } catch (error) {
      logger.error("booking.email_enqueue_failed", {
        bookingId: event.details.booking.id,
        template: email.template,
        ...errorSummary(error),
      });
    }
  }
}

/**
 * A seat left a booking that goes on (EVT-012), inside the transaction that removed it: the seat
 * and the hosts are emailed (built now, as the attendee row is gone afterwards) and the host's
 * calendar event drops the seat.
 */
export async function queueSeatLeft(
  tx: Tx,
  input: { details: BookingDetails; booking: BookingRow; seat: AttendeeRow; cancelledBy: "host" | "attendee"; reason?: string },
): Promise<void> {
  const env = getEnv();
  const cipher = cipherFromEnv(env);
  const db = fromDrizzle(tx, sql);
  const { details, booking, seat, cancelledBy, reason } = input;
  const emails = buildBookingEmails({ kind: "cancelled", details: { ...details, booking }, seat, cancelledBy, reason }, env.APP_URL, Date.now());
  for (const email of emails) await enqueue("emailSend", sealEmail(cipher, email), { db });
  await enqueue("bookingProcess", { bookingId: booking.id, event: "cancelled", seatLeft: true }, { db });
}

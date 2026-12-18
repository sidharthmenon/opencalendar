"use server";

import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fromDrizzle } from "pg-boss";
import { z } from "zod";
import { getDb } from "@/db/client";
import { getIntegrationDeps } from "@/features/calendars/server/runtime";
import { resyncForHost } from "@/features/calendars/server/sync";
import type { ActionState } from "@/lib/actions";
import { requireUser } from "@/lib/auth/session";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { enqueue } from "@/lib/jobs/enqueue";
import { sealEmail } from "@/lib/jobs/queues";
import { errorSummary, logger } from "@/lib/logger";
import { removeSeatByHost } from "./decisions";
import { requestReschedule, rescheduleRequestEmail } from "./reschedule-request";
import { queueSeatLeft } from "./send";
import { BookingFailure, cancelByHost, findBookingById } from "./service";

const schema = z.object({
  bookingId: z.string().min(1).max(64),
  reason: z.string().trim().max(500).optional(),
});

/** Host cancels a booking (BKG-010). Only a host of the booking can; the service enforces it. */
export async function hostCancelAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = schema.safeParse({ bookingId: formData.get("bookingId"), reason: formData.get("reason") || undefined });
  if (!parsed.success) return { status: "error", message: "Invalid request." };
  try {
    await cancelByHost(getDb(), {
      hostId: user.id,
      bookingId: parsed.data.bookingId,
      reason: parsed.data.reason,
      now: Date.now(),
      // Queued in the cancelling transaction: the calendar cleanup and emails can't be lost.
      onCommit: async (tx, cancelled) => {
        await enqueue("bookingProcess", { bookingId: cancelled.id, event: "cancelled" }, { db: fromDrizzle(tx, sql) });
      },
    });
  } catch (error) {
    if (error instanceof BookingFailure) return { status: "error", message: "This booking can't be cancelled anymore." };
    throw error;
  }
  revalidatePath("/bookings");
  // The booking leaves the Upcoming list, so the confirmation is shown at page level.
  redirect("/bookings?notice=cancelled");
}

/**
 * Host asks the invitee to pick a new time (BKG-010). The booking is NOT cancelled: it stays on
 * its current time, marked "new time requested", until the invitee reschedules through the
 * emailed link. Asking again re-sends the email.
 */
export async function requestRescheduleAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = schema.safeParse({ bookingId: formData.get("bookingId"), reason: formData.get("reason") || undefined });
  if (!parsed.success) return { status: "error", message: "Invalid request." };
  const env = getEnv();
  const cipher = cipherFromEnv(env);
  const result = await requestReschedule(getDb(), cipher, {
    hostId: user.id,
    bookingId: parsed.data.bookingId,
    message: parsed.data.reason,
    now: Date.now(),
    appUrl: env.APP_URL,
  });
  if (!result.ok) {
    return {
      status: "error",
      message:
        result.reason === "NOT_FOUND"
          ? "This booking can't be rescheduled anymore."
          : "The invitee can't move this booking online (recurring, seated, or rescheduling is turned off). Contact them directly or cancel it.",
    };
  }
  const email = rescheduleRequestEmail(result);
  if (!email) return { status: "error", message: "This booking has no invitee to email." };
  try {
    await enqueue("emailSend", sealEmail(cipher, email));
  } catch (error) {
    logger.error("booking.reschedule_request_email_failed", { bookingId: result.details.booking.id, ...errorSummary(error) });
    return { status: "error", message: "The email couldn't be sent. Please try again." };
  }
  logger.info("booking.reschedule_requested", { bookingId: result.details.booking.id });
  revalidatePath("/bookings");
  return { status: "success", message: `We emailed ${email.props.attendeeName} a link to pick a new time. The meeting stays booked until they do.` };
}

/**
 * Host's "Sync to Google Calendar" on the bookings page: rewrites the booking's Google event with
 * its current details and participants (creating it if it's missing). Runs now, not in the queue,
 * so the host sees the result.
 */
export async function syncToGoogleAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = schema.pick({ bookingId: true }).safeParse({ bookingId: formData.get("bookingId") });
  if (!parsed.success) return { status: "error", message: "Invalid request." };
  const result = await resyncForHost(getIntegrationDeps(), user.id, parsed.data.bookingId);
  if (!result) return { status: "error", message: "This booking can't be synced anymore." };
  revalidatePath("/bookings"); // shows or clears the row's "Calendar sync failed" badge
  if (result.failures.length) {
    logger.warn("booking.manual_sync_failed", { bookingId: parsed.data.bookingId, failures: result.failures.length });
    return { status: "error", message: "Google Calendar couldn't be updated. Try again in a moment." };
  }
  if (!result.google) return { status: "error", message: "No Google calendar to sync to. Choose one for new events in Settings → Calendars." };
  return { status: "success", message: "Google Calendar updated." };
}

const removeSchema = schema.extend({ attendeeId: z.string().min(1).max(64) });

const REMOVE_FAILURES: Partial<Record<BookingFailure["code"], string>> = {
  NOT_FOUND: "This attendee is no longer booked.",
  NOT_ALLOWED: "Only attendees of group meetings can be removed.",
  ALREADY_CANCELLED: "This meeting was already cancelled.",
  IN_PAST: "This meeting has already ended.",
};

/**
 * Host removes one attendee from a group meeting (EVT-012). They are emailed (with the host's
 * reason) and taken off the calendar event; the others stay booked. Removing the last attendee
 * cancels the meeting the usual way.
 */
export async function removeAttendeeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = removeSchema.safeParse({
    bookingId: formData.get("bookingId"),
    attendeeId: formData.get("attendeeId"),
    reason: formData.get("reason") || undefined,
  });
  if (!parsed.success) return { status: "error", message: "Invalid request." };
  const { bookingId, attendeeId, reason } = parsed.data;
  const db = getDb();
  const details = await findBookingById(db, bookingId);
  let result;
  try {
    result = await removeSeatByHost(db, {
      hostId: user.id,
      bookingId,
      attendeeId,
      reason,
      now: Date.now(),
      // Queued in the same transaction: the emails and calendar update can't be lost.
      onCommit: async (tx, row, seat, last) => {
        if (last || !details) await enqueue("bookingProcess", { bookingId: row.id, event: "cancelled" }, { db: fromDrizzle(tx, sql) });
        else await queueSeatLeft(tx, { details, booking: row, seat, cancelledBy: "host", reason });
      },
    });
  } catch (error) {
    if (error instanceof BookingFailure) return { status: "error", message: REMOVE_FAILURES[error.code] ?? "That didn't work." };
    throw error;
  }
  logger.info("booking.seat_removed_by_host", { bookingId, last: result.bookingCancelled });
  revalidatePath("/bookings");
  // The attendee's row (and this dialog) is gone, so the confirmation is shown at page level.
  redirect(`/bookings?notice=${result.bookingCancelled ? "last_attendee_removed" : "attendee_removed"}`);
}

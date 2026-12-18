import { ChevronDown } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { TeamBadge } from "@/features/teams/components/team-badge";
import { QuickDecision } from "@/features/dashboard/components/quick-decision";
import { locationSummary, meetingJoinUrl, relativeStart } from "@/features/dashboard/overview";
import { cn } from "@/lib/cn";
import { type FormatPrefs, formatTime } from "@/lib/format";
import { formatAnswer, guestsLabel, initials, sourceLabel } from "../host-list";
import type { BookingTab, HostBooking } from "../server/service";
import { DecisionForm } from "./decision-form";
import { HostBookingActions, RemoveAttendee } from "./host-booking-actions";
import { NoShowControls } from "./no-show-controls";
import { SyncToGoogleButton } from "./sync-google-button";

const pill = "h-auto rounded-full px-2 py-0.5";

function Detail({ label, children, stacked }: { label: string; children: ReactNode; stacked?: boolean }) {
  return (
    <div className={stacked ? "flex flex-col" : "grid grid-cols-[minmax(0,100px)_minmax(0,1fr)] gap-x-4 md:grid-cols-[120px_minmax(0,1fr)]"}>
      {/* The hidden colon keeps "Company: ACME" readable as one phrase for screen readers. */}
      <dt className="text-muted-foreground">
        {label}
        <span className="sr-only">{": "}</span>
      </dt>
      <dd className="m-0 min-w-0 break-words">{children}</dd>
    </div>
  );
}

function statusLine(b: HostBooking): string | null {
  if (b.status === "rejected") return `Rejected${b.rejectionReason ? `: ${b.rejectionReason}` : ""}`;
  if (b.status === "cancelled")
    return `${b.rescheduled ? "Rescheduled" : `Cancelled by ${b.cancelledBy ?? "system"}`}${b.cancellationReason ? `: ${b.cancellationReason}` : ""}`;
  return null;
}

type Seat = HostBooking["attendees"][number];

const avatar = "flex shrink-0 items-center justify-center rounded-full bg-muted font-semibold";

/**
 * Group meetings (EVT-012): every seat with their own notes and answers (only the host sees them
 * all), and a Remove button while the meeting is upcoming.
 */
function AttendeeList({ b, seats, removable }: { b: HostBooking; seats: Seat[]; removable: boolean }) {
  return (
    <section aria-labelledby={`attendees-${b.id}`} className="flex flex-col gap-2">
      <h4 id={`attendees-${b.id}`} className="text-[13px] font-medium">
        Attendees <span className="font-normal text-muted-foreground">· {seats.length} of {b.seatsPerSlot} seats</span>
      </h4>
      <ul className="divide-y divide-border overflow-hidden rounded-[10px] border border-border bg-card">
        {seats.map((a) => {
          const answers = Object.entries(a.responses ?? {});
          return (
            <li key={a.id} className="flex items-start gap-3 px-3 py-2.5">
              <span aria-hidden className={cn(avatar, "size-7 text-[11px]")}>
                {initials(a.name)}
              </span>
              <div className="flex min-w-0 grow flex-col gap-0.5 text-[13px]">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium">{a.name}</span>
                  {a.noShow && (
                    <Badge variant="muted" className={pill}>
                      No-show
                    </Badge>
                  )}
                </div>
                <span className="break-all text-muted-foreground">{a.email}</span>
                {(a.notes || answers.length > 0) && (
                  <dl className="mt-1.5 flex flex-col gap-1.5">
                    {answers.map(([key, value]) => (
                      <Detail key={key} label={b.questionLabels[key] ?? key} stacked>
                        {formatAnswer(value)}
                      </Detail>
                    ))}
                    {a.notes && (
                      <Detail label="Notes" stacked>
                        “{a.notes}”
                      </Detail>
                    )}
                  </dl>
                )}
              </div>
              {removable && <RemoveAttendee bookingId={b.id} attendee={{ id: a.id, name: a.name, email: a.email }} last={seats.length === 1} />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * One booking on the host's Bookings page (BKG-010): time, invitee, badges and the row's main
 * action, with answers, guests, notes and the remaining actions in an expandable details area.
 */
export function HostBookingRow({
  b,
  tab,
  prefs,
  now,
  isNext,
  defaultOpen,
  googleLinked,
}: {
  b: HostBooking;
  tab: BookingTab;
  prefs: FormatPrefs;
  now: number;
  isNext: boolean;
  defaultOpen: boolean;
  /** The host has a Google Calendar connected: offer "Sync to Google Calendar". */
  googleLinked: boolean;
}) {
  const startAt = b.startAt.getTime();
  const endAt = b.endAt.getTime();
  const primary = b.attendees.find((a) => !a.isGuest) ?? b.attendees[0];
  const guests = b.attendees.filter((a) => a.isGuest);
  const seated = b.seatsPerSlot !== null;
  const seats = seated ? b.attendees.filter((a) => !a.isGuest) : [];
  const name =
    seats.length > 1 ? `${seats[0].name} and ${seats.length - 1} ${seats.length === 2 ? "other" : "others"}` : (primary?.name ?? "Invitee");
  const minutes = Math.round((endAt - startAt) / 60_000);
  const location = locationSummary(b.locationKind, b.locationValue);
  const joinUrl = isNext ? meetingJoinUrl(b.locationValue) : null;
  const locationUrl = meetingJoinUrl(b.locationValue);
  const pending = b.status === "pending";
  const decidable = pending && endAt > now && (tab === "upcoming" || tab === "unconfirmed");
  const status = statusLine(b);
  const source = sourceLabel(b.source, b.utm);
  const answers = Object.entries(b.responses);

  return (
    <Collapsible asChild defaultOpen={defaultOpen}>
      <li className="flex flex-col gap-3 border-t border-border px-4 py-3.5 first:border-t-0 data-[state=open]:bg-background md:grid md:grid-cols-[96px_minmax(0,1fr)_auto] md:items-center md:gap-x-4 md:gap-y-3.5 md:px-5 md:py-4">
        <div className="flex items-center gap-2 tabular-nums md:flex-col md:items-start md:gap-0 md:self-start md:pt-1">
          <span className="text-sm font-semibold">
            {formatTime(startAt, prefs)}
            <span className="md:hidden"> – {formatTime(endAt, prefs)}</span>
          </span>
          <span className="hidden text-xs text-muted-foreground md:block">– {formatTime(endAt, prefs)}</span>
        </div>

        <div className="flex min-w-0 items-center gap-3">
          {seats.length > 1 ? (
            <span aria-hidden className="flex shrink-0 -space-x-1 self-start md:self-center">
              {seats.slice(0, 3).map((a) => (
                <span key={a.id} className={cn(avatar, "size-8 text-xs ring-2 ring-card")}>
                  {initials(a.name)}
                </span>
              ))}
            </span>
          ) : (
            <span aria-hidden className={cn(avatar, "size-8 self-start text-xs md:self-center")}>
              {initials(name)}
            </span>
          )}
          <div className="flex min-w-0 flex-col gap-[3px]">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <h3 className="text-sm font-semibold">
                <span className="sr-only">{b.eventTitle} with </span>
                {name}
              </h3>
              {primary && seats.length <= 1 && <span className="min-w-0 truncate text-[13px] text-muted-foreground">{primary.email}</span>}
              {seated && (
                <Badge variant="muted" className={pill}>
                  {seats.length} of {b.seatsPerSlot} seats
                </Badge>
              )}
              {isNext && (
                <Badge variant="highlight" className={pill}>
                  {relativeStart(startAt, now)}
                </Badge>
              )}
              {pending && (
                <Badge variant={decidable ? "warning" : "muted"} className={pill}>
                  {decidable ? "Needs confirmation" : "Never confirmed"}
                </Badge>
              )}
              {b.teamName && <TeamBadge name={b.teamName} />}
              {b.rescheduleRequestedAt && (b.status === "accepted" || b.status === "pending") && (
                <Badge variant="warning" className={pill}>
                  New time requested
                </Badge>
              )}
              {b.recurringSeriesId && (
                <Badge variant="muted" className={pill}>
                  Recurring
                </Badge>
              )}
              {guests.length > 0 && (
                <Badge variant="outline" className={cn(pill, "text-muted-foreground")}>
                  {guestsLabel(guests.length)}
                </Badge>
              )}
              {b.syncFailed && (
                <Badge variant="danger" className={pill}>
                  Calendar sync failed
                </Badge>
              )}
            </div>
            <span className="text-[13px] text-muted-foreground">
              {b.eventTitle} · {location.label} · {minutes} min
            </span>
            {status && <p className="text-[13px] text-destructive">{status}</p>}
          </div>
        </div>

        <div className="flex items-center gap-2 md:justify-end md:self-start">
          {decidable && (
            <div className="flex-1 md:flex-none">
              <QuickDecision bookingId={b.id} label={`${b.eventTitle} with ${name}`} />
            </div>
          )}
          {joinUrl && (
            <Button asChild className="h-11 flex-1 rounded-md px-3.5 text-sm md:h-9 md:flex-none md:text-[13px]">
              <a href={joinUrl} target="_blank" rel="noreferrer">
                Join
              </a>
            </Button>
          )}
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              aria-label={`Details for ${name}`}
              className="ml-auto size-11 rounded-md text-muted-foreground md:ml-0 md:size-9 [&[data-state=open]>svg]:rotate-180"
            >
              <ChevronDown aria-hidden />
            </Button>
          </CollapsibleTrigger>
        </div>

        <CollapsibleContent className="flex min-w-0 flex-col gap-3.5 md:col-start-2 md:col-end-3 md:ml-11">
          {seats.length > 0 && <AttendeeList b={b} seats={seats} removable={tab === "upcoming" && b.status === "accepted"} />}
          <dl className="flex flex-col gap-1.5 text-[13px]">
            {answers.map(([key, value]) => (
              <Detail key={key} label={b.questionLabels[key] ?? key}>
                {formatAnswer(value)}
              </Detail>
            ))}
            {guests.length > 0 && <Detail label="Guests">{guests.map((g) => g.email).join(", ")}</Detail>}
            {b.notes && <Detail label="Notes">“{b.notes}”</Detail>}
            {b.locationValue && (
              <Detail label="Location">
                {locationUrl ? (
                  <a
                    href={locationUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="break-all text-highlight-text hover:underline"
                  >
                    {b.locationValue}
                  </a>
                ) : (
                  b.locationValue
                )}
              </Detail>
            )}
            {source && <Detail label="Source">{source}</Detail>}
          </dl>
          {b.syncFailed && (
            <p className="text-[13px] text-destructive">
              Calendar sync failed for this booking.{" "}
              <Link href="/settings/calendars" className="underline">
                Check your calendars
              </Link>
              .
            </p>
          )}
          {tab === "upcoming" && b.status === "accepted" && primary && (
            <HostBookingActions
              bookingId={b.id}
              invitee={seated ? { name: "every attendee", email: "" } : { name: primary.name, email: primary.email }}
              canReschedule={b.canRequestReschedule}
            />
          )}
          {googleLinked && b.status === "accepted" && <SyncToGoogleButton bookingId={b.id} label={`${b.eventTitle} with ${name}`} />}
          {decidable && (
            <div className="md:max-w-sm">
              {/* Declining with a message for the invitee; the row's buttons decide in one click. */}
              <DecisionForm bookingId={b.id} initial="reject" />
            </div>
          )}
          {tab === "past" && b.status === "accepted" && (
            <NoShowControls
              bookingId={b.id}
              host={{ noShow: b.hostNoShow }}
              attendees={b.attendees.map((a) => ({ id: a.id, label: a.isGuest ? a.email : a.name, noShow: a.noShow }))}
            />
          )}
        </CollapsibleContent>
      </li>
    </Collapsible>
  );
}

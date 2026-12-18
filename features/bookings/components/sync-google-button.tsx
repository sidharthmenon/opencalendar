"use client";

import { RefreshCw } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { type ActionState, idle } from "@/lib/actions";
import { cn } from "@/lib/cn";
import { syncToGoogleAction } from "../server/host-actions";

/** "Sync to Google Calendar" in a booking's details on the bookings page; the result shows below it. */
export function SyncToGoogleButton({ bookingId, label }: { bookingId: string; label: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(syncToGoogleAction, idle);
  return (
    <form action={action} className="flex flex-col gap-1.5 md:items-start">
      <input type="hidden" name="bookingId" value={bookingId} />
      <Button
        type="submit"
        variant="outline"
        disabled={pending}
        title="Sync to Google Calendar"
        className="h-11 rounded-md bg-card px-3.5 text-sm md:h-9 md:text-[13px]"
      >
        <RefreshCw aria-hidden className={cn(pending && "animate-spin")} />
        {pending ? "Syncing…" : "Sync to Google Calendar"}
        <span className="sr-only"> for {label}</span>
      </Button>
      {state.status !== "idle" && !pending && (
        <p
          role={state.status === "error" ? "alert" : "status"}
          className={cn("text-xs", state.status === "error" ? "text-destructive" : "text-muted-foreground")}
        >
          {state.message}
        </p>
      )}
    </form>
  );
}

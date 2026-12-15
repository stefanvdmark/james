import { useState } from "react";
import { MEASUREMENTS, formatValue, type StateSnapshot, type VesselEvent } from "@james/shared";
import { Button } from "@james/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@james/ui/table";
import { EmptyCard, EventHead, EventRow } from "./Overview";
import { Disclosure, SeverityBadge, SimTag, ToggleRow, toggleButtonClass } from "./ui";

type Filter = "all" | "alerts";

function EventItem({ e, highlight }: { e: VesselEvent; highlight: boolean }) {
  const d = new Date(e.ts);
  const hasBefore = e.readings.some((r) => r.before !== undefined);
  return (
    <EventRow highlight={highlight}>
      <EventHead>
        <SeverityBadge severity={e.severity} />
        <span className="font-semibold">{e.title}</span>
        {e.simulated && <SimTag />}
        <time dateTime={e.ts}>
          {d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} {d.toLocaleTimeString("en-GB")}
        </time>
      </EventHead>
      <p className="m-0 mt-1.5 text-[0.95rem]">{e.detail}</p>
      {e.readings.length > 0 && (
        <Disclosure summary={`Readings at the time (${e.readings.length})`} className="mt-1.5 text-sm">
          <div className="mt-2 rounded-lg border">
            <Table>
              <TableHeader className="bg-sand">
                <TableRow>
                  <TableHead scope="col">Reading</TableHead>
                  {hasBefore && <TableHead scope="col">Before</TableHead>}
                  <TableHead scope="col">At the event</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {e.readings.map((r) => (
                  <TableRow key={r.id}>
                    <TableHead scope="row" className="font-medium text-foreground">
                      {MEASUREMENTS[r.id].label}
                    </TableHead>
                    {hasBefore && <TableCell className="tabular-nums">{r.before === undefined ? "—" : formatValue(r.id, r.before)}</TableCell>}
                    <TableCell className="tabular-nums">
                      {r.quality === "ok" ? formatValue(r.id, r.value) : r.quality === "stale" ? `${formatValue(r.id, r.value)} (not updating)` : "no data"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <p className="m-0 mt-1.5 text-muted-foreground">Source: {e.source.label ?? e.source.adapter}</p>
        </Disclosure>
      )}
    </EventRow>
  );
}

export function Events({ snapshot, newestSeen }: { snapshot: StateSnapshot; newestSeen: string | null }) {
  const [filter, setFilter] = useState<Filter>("all");
  const events = snapshot.events.filter((e) => filter === "all" || e.severity === "warning" || e.severity === "alarm");
  return (
    <div>
      <h1>Events</h1>
      <ToggleRow label="Filter events" className="mb-3">
        <Button variant="outline" className={toggleButtonClass} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
          All events
        </Button>
        <Button variant="outline" className={toggleButtonClass} aria-pressed={filter === "alerts"} onClick={() => setFilter("alerts")}>
          Warnings and alarms
        </Button>
      </ToggleRow>
      {events.length === 0 ? (
        <EmptyCard>{filter === "alerts" ? "No warnings or alarms." : "No events yet. Changes on board, connection problems and alarms will appear here."}</EmptyCard>
      ) : (
        <ul className="m-0 grid list-none gap-2 p-0">
          {events.map((e) => (
            <EventItem key={e.id} e={e} highlight={newestSeen !== null && e.ts > newestSeen} />
          ))}
        </ul>
      )}
      <p className="mt-3 text-sm text-muted-foreground">James keeps a bounded history of recent events. Times are shown in your browser's time zone.</p>
    </div>
  );
}

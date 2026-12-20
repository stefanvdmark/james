import { useCallback, useEffect, useState } from "react";
import { BellRing, Check, CheckCheck, Eye, FlaskConical, Info, Send, SlidersHorizontal, X } from "lucide-react";
import {
  CATEGORY_LABEL,
  EVENT_CATEGORIES,
  MODE_POLICY_LABEL,
  SEVERITIES,
  SIMULATIONS,
  SIMULATION_LABEL,
  VESSEL_MODES,
  type ChannelKind,
  type EventCategory,
  type JamesEvent,
  type NotificationTestResult,
  type Severity,
  type SimulationKind,
} from "@james/marine";
import { api, ApiError, type ChannelsResponse, type EventQuery } from "../lib/api";
import { useNotificationSummary, usePoll, useTick } from "../lib/hooks";
import { navigate, useQuery } from "../lib/router";
import { store } from "../lib/store";
import { PageHeader } from "../components/Shell";
import { Button, Card, cx, EmptyState, LoadingRows, Pill, Segmented, StatusAlert, Toggle } from "../components/common";
import { DeliveryLine, EventRow, fmtDuration, SEVERITY_LABEL, SeverityBadge } from "../components/health";

type Tab = "inbox" | "test" | "policies";

export function NotificationsPage() {
  const query = useQuery();
  const tab = (["inbox", "test", "policies"].includes(query.get("tab") ?? "") ? query.get("tab") : "inbox") as Tab;
  const setTab = (t: Tab) => navigate(t === "inbox" ? "/notifications" : `/notifications?tab=${t}`, true);
  return (
    <div className="mx-auto max-w-[1100px] p-3 sm:p-5">
      <PageHeader
        title="Notifications"
        subtitle="Alarms and events from the boat server and connected systems. Acknowledging an alarm does not resolve it; it resolves when the condition clears."
      />
      <Segmented
        label="Notification Center section"
        value={tab}
        onChange={setTab}
        className="mb-4"
        options={[
          { value: "inbox", label: <span className="inline-flex items-center gap-1.5"><BellRing size={15} /> Inbox</span> },
          { value: "test", label: <span className="inline-flex items-center gap-1.5"><FlaskConical size={15} /> Test &amp; simulate</span> },
          { value: "policies", label: <span className="inline-flex items-center gap-1.5"><SlidersHorizontal size={15} /> Delivery</span> },
        ]}
      />
      {tab === "inbox" && <Inbox />}
      {tab === "test" && <TestPanel />}
      {tab === "policies" && <Policies />}
    </div>
  );
}

function Inbox() {
  const summary = useNotificationSummary();
  const now = Date.now();
  useTick();
  const [state, setState] = useState<"active" | "all" | "resolved">("all");
  const [severity, setSeverity] = useState<Severity | "any">("any");
  const [category, setCategory] = useState<EventCategory | "any">("any");
  const [showDismissed, setShowDismissed] = useState(false);
  const [events, setEvents] = useState<JamesEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(50);

  const q: EventQuery = { state, severity: severity === "any" ? undefined : [severity], category: category === "any" ? undefined : [category], dismissed: showDismissed, limit };
  const load = useCallback(async () => {
    try {
      const r = await api.notifications(q);
      setEvents(r.events);
      store.setNotifications(r.summary);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, severity, category, showDismissed, limit]);
  useEffect(() => void load(), [load]);
  // Reload when the server announces a change (new event, resolve, ack elsewhere).
  const stamp = summary ? `${summary.unread}/${summary.activeAlarms}/${summary.latest[0]?.updatedAt ?? ""}` : "";
  useEffect(() => void load(), [stamp, load]);

  const act = async (e: JamesEvent, action: "ack" | "read" | "dismiss") => {
    try {
      const r = await api.notificationAction(e.id, action);
      store.setNotifications(r.summary);
      await load();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409 ? "An active alarm cannot be dismissed. Acknowledge it; it clears when the condition is gone." : (err as Error).message);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented size="sm" label="State" value={state} onChange={setState} options={[{ value: "all", label: "All" }, { value: "active", label: `Active${summary?.activeAlarms ? ` (${summary.activeAlarms})` : ""}` }, { value: "resolved", label: "Resolved" }]} />
        <label className="sr-only" htmlFor="sev">Severity</label>
        <select id="sev" value={severity} onChange={(e) => setSeverity(e.target.value as Severity | "any")} className="h-9 rounded-md border border-input bg-card px-2 text-sm">
          <option value="any">All severities</option>
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>{SEVERITY_LABEL[s]}</option>
          ))}
        </select>
        <label className="sr-only" htmlFor="cat">Category</label>
        <select id="cat" value={category} onChange={(e) => setCategory(e.target.value as EventCategory | "any")} className="h-9 rounded-md border border-input bg-card px-2 text-sm">
          <option value="any">All categories</option>
          {EVENT_CATEGORIES.map((c) => (
            <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>
          ))}
        </select>
        <Button size="sm" variant={showDismissed ? "primary" : "ghost"} onClick={() => setShowDismissed((x) => !x)} aria-pressed={showDismissed}>
          Show dismissed
        </Button>
        <Button
          size="sm"
          className="ml-auto"
          disabled={!summary?.unread}
          onClick={async () => {
            const r = await api.readAll();
            store.setNotifications(r.summary);
            await load();
          }}
        >
          <CheckCheck size={15} /> Mark all read
        </Button>
      </div>
      {error && <StatusAlert tone="warn" title={error} />}
      {!events ? (
        <Card><LoadingRows /></Card>
      ) : events.length === 0 ? (
        <EmptyState title={state === "active" ? "No active alarms" : "No notifications"}>Notifications are stored on the boat server and kept across restarts.</EmptyState>
      ) : (
        <ul className="space-y-2" data-testid="notification-list">
          {events.map((e) => {
            const activeAlarm = e.kind === "alarm" && e.active;
            return (
              <EventRow
                key={e.id}
                e={e}
                now={now}
                actions={
                  <>
                    {e.link && (
                      <Button size="sm" variant="ghost" onClick={() => { void act(e, "read"); navigate(e.link!); }}>
                        Open
                      </Button>
                    )}
                    {activeAlarm && !e.acknowledgedAt && (
                      <Button size="sm" variant="primary" onClick={() => void act(e, "ack")}>
                        <Check size={15} /> Acknowledge
                      </Button>
                    )}
                    {!e.readAt && !activeAlarm && (
                      <Button size="sm" onClick={() => void act(e, "read")}>
                        <Eye size={15} /> Mark read
                      </Button>
                    )}
                    {!activeAlarm && !e.dismissedAt && (
                      <Button size="sm" variant="ghost" onClick={() => void act(e, "dismiss")}>
                        <X size={15} /> Dismiss
                      </Button>
                    )}
                  </>
                }
              />
            );
          })}
        </ul>
      )}
      {events && events.length >= limit && (
        <Button size="sm" variant="ghost" onClick={() => setLimit((l) => Math.min(500, l + 50))}>
          Show older
        </Button>
      )}
    </div>
  );
}

function TestPanel() {
  const { data: ch } = usePoll(() => api.channels(), 60_000);
  const [severity, setSeverity] = useState<Severity>("INFO");
  const [channel, setChannel] = useState<ChannelKind>("in_app");
  const [recipient, setRecipient] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<NotificationTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deliver, setDeliver] = useState(false);
  const [simResult, setSimResult] = useState<string | null>(null);
  const channels = ch?.channels ?? [];
  const sel = channels.find((c) => c.id === channel);

  const send = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api.testNotification({ severity, channel, recipient: recipient || undefined, message: message || undefined }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const sim = async (k: SimulationKind) => {
    setSimResult(null);
    try {
      const r = await api.simulate(k, deliver);
      store.setNotifications(r.summary);
      setSimResult(k === "system_recovery" ? `Resolved ${r.events.length} simulated alarm(s).` : `Simulated: ${r.events.map((e) => e.title.replace(/^Simulated: /, "")).join(", ")}. See the Inbox.`);
    } catch (e) {
      setSimResult((e as Error).message);
    }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Test notification" icon={<Send />}>
        <p className="mb-3 text-sm text-muted-foreground">Runs the real pipeline: event store, policy, delivery adapter, retries. The message is marked [TEST].</p>
        <div className="space-y-3">
          <div>
            <p className="mb-1 text-xs font-semibold text-muted-foreground">Severity</p>
            <Segmented size="sm" label="Severity" value={severity} onChange={setSeverity} options={SEVERITIES.map((s) => ({ value: s, label: SEVERITY_LABEL[s] }))} />
          </div>
          <div>
            <p className="mb-1 text-xs font-semibold text-muted-foreground">Channel</p>
            <div className="flex flex-wrap gap-2">
              {channels.map((c) => (
                <Button key={c.id} size="sm" variant={channel === c.id ? "primary" : "outline"} disabled={!c.implemented || !c.configured} onClick={() => { setChannel(c.id); setRecipient(""); }} title={c.detail ?? undefined} aria-pressed={channel === c.id}>
                  {c.label}
                  {!c.implemented ? " (planned)" : !c.configured ? " (not set up)" : ""}
                </Button>
              ))}
            </div>
          </div>
          {sel && sel.recipients.length > 0 && (
            <div>
              <label htmlFor="rcpt" className="mb-1 block text-xs font-semibold text-muted-foreground">Recipient</label>
              <select id="rcpt" value={recipient} onChange={(e) => setRecipient(e.target.value)} className="h-10 w-full rounded-md border border-input bg-card px-2 text-sm">
                <option value="">All recipients ({sel.recipients.length})</option>
                {sel.recipients.map((r) => (
                  <option key={r.id} value={r.id}>{r.label}</option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label htmlFor="msg" className="mb-1 block text-xs font-semibold text-muted-foreground">Message (optional)</label>
            <input id="msg" value={message} maxLength={300} onChange={(e) => setMessage(e.target.value)} placeholder="Test notification from James." className="h-10 w-full rounded-md border border-input bg-card px-3 text-sm" />
          </div>
          <Button variant="primary" onClick={() => void send()} disabled={busy} data-testid="send-test">
            <Send size={16} /> {busy ? "Sending…" : "Send test"}
          </Button>
          {error && <p className="text-sm text-destructive">{error}</p>}
          {result && (
            <div className="rounded-lg border border-border bg-muted/40 p-3" data-testid="test-result">
              <p className="mb-1 text-sm font-semibold">Result</p>
              <ul className="space-y-1">
                {result.deliveries.map((d) => (
                  <DeliveryLine key={d.id} d={d} />
                ))}
              </ul>
              {result.deliveries.some((d) => d.channel === "homeassistant") && <p className="mt-2 text-xs text-muted-foreground">"Submitted" means Home Assistant accepted the request. Whether the phone showed it depends on the companion app and the phone's network; check the phone.</p>}
            </div>
          )}
        </div>
      </Card>
      <Card title="Simulations" icon={<FlaskConical />} tone="demo">
        <p className="mb-3 text-sm text-muted-foreground">
          Creates clearly labelled simulated alarms to check what you would see. Nothing is stopped, disconnected or switched: no service, network or equipment is touched.
        </p>
        <Toggle checked={deliver} onChange={setDeliver} label="Also send to push channels" description="Off: in-app only. On: pushed like a real alarm, titled [SIMULATION]." />
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {SIMULATIONS.map((k) => (
            <Button key={k} variant={k === "system_recovery" ? "secondary" : "outline"} onClick={() => void sim(k)} data-testid={`sim-${k}`}>
              {SIMULATION_LABEL[k]}
            </Button>
          ))}
        </div>
        {simResult && <p className="mt-3 text-sm" role="status">{simResult}</p>}
      </Card>
    </div>
  );
}

function Policies() {
  const { data, error } = usePoll(() => api.channels(), 60_000);
  const [mode, setMode] = useState<string | null>(null);
  if (error && !data) return <StatusAlert tone="warn" title={error} />;
  if (!data) return <Card><LoadingRows /></Card>;
  const m = (mode ?? data.mode) as keyof ChannelsResponse["modes"];
  const pol = data.modes[m];
  return (
    <div className="space-y-4">
      <Card title="Channels" icon={<Send />}>
        <ul className="divide-y divide-border/60">
          {data.channels.map((c) => (
            <li key={c.id} className="flex min-h-12 flex-wrap items-center gap-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{c.label}</span>
                <span className="block text-xs text-muted-foreground">{c.detail}</span>
                {c.recipients.length > 0 && <span className="block text-xs text-muted-foreground">Recipients: {c.recipients.map((r) => r.label).join(", ")}</span>}
              </span>
              <Pill tone={!c.implemented ? "neutral" : c.configured ? "ok" : "warn"}>{!c.implemented ? "Planned" : c.configured ? "Ready" : "Not set up"}</Pill>
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Policies" icon={<SlidersHorizontal />} action={<span className="text-xs text-muted-foreground">Edit in james.config.json (notifications)</span>}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Segmented size="sm" label="Vessel mode" value={m} onChange={(v) => setMode(v)} options={VESSEL_MODES.map((v) => ({ value: v, label: `${MODE_POLICY_LABEL[v]}${v === data.mode ? " •" : ""}` }))} />
          <span className="text-xs text-muted-foreground">• current mode</span>
        </div>
        <div className="scroll-thin overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr className="text-left">
                <th className="py-1.5 font-medium">Category</th>
                <th className="py-1.5 font-medium">In-app from</th>
                <th className="py-1.5 font-medium">Push from</th>
                <th className="py-1.5 font-medium">Push to</th>
                <th className="py-1.5 font-medium">Cooldown</th>
                <th className="py-1.5 font-medium">Repeat</th>
                <th className="py-1.5 font-medium">Escalation</th>
              </tr>
            </thead>
            <tbody>
              {EVENT_CATEGORIES.map((c) => {
                const p = pol[c];
                return (
                  <tr key={c} className="border-t border-border/50">
                    <td className="py-1.5 font-medium">{CATEGORY_LABEL[c]}</td>
                    <td className="py-1.5">{p.enabled ? <SeverityBadge severity={p.minSeverity} /> : <Pill>Off</Pill>}</td>
                    <td className="py-1.5">{p.channels.length ? <SeverityBadge severity={p.pushMinSeverity} /> : "—"}</td>
                    <td className="py-1.5 text-xs">{p.channels.length ? p.channels.join(", ") : "In-app only"}</td>
                    <td className="py-1.5 tnum text-xs">{fmtDuration(p.cooldownSec)}</td>
                    <td className="py-1.5 tnum text-xs">{p.repeatIntervalSec ? `every ${fmtDuration(p.repeatIntervalSec)}, max ${p.maxRepeats}` : "—"}</td>
                    <td className="py-1.5 text-xs">{p.escalation?.channels.length ? `after ${fmtDuration(p.escalation.afterSec)} → ${p.escalation.channels.join(", ")}` : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className={cx("mt-3 flex items-start gap-2 text-xs text-muted-foreground")}>
          <Info size={14} className="mt-px shrink-0" />
          Failed pushes are retried up to {data.retry.maxAttempts} times (from {data.retry.baseDelaySec} s, at most every {fmtDuration(data.retry.maxDelaySec)}) and keep their original time. After {fmtDuration(data.retry.maxAgeSec)} they expire instead of arriving late. Existing Home Assistant alarm automations are not changed by James; see NOTIFICATIONS.md before enabling push for the same alarms.
        </p>
      </Card>
    </div>
  );
}

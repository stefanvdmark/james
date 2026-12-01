/**
 * Editable landing page copy. Keep claims honest:
 * - only list features under "available" that the public demo really shows;
 * - no prices, customer numbers, testimonials, certifications or guarantees;
 * - never imply that AI, remote access or phone notifications work without internet.
 */

export const hero = {
  eyebrow: "Early development · v0.1 preview",
  title: "Meet James. Your boat, understood.",
  lead: "James is an onboard companion that brings your boat's systems together, explains what needs your attention, and keeps the essentials working on board — even without internet.",
  audience:
    "Made for owners of cruising sail and motor boats who want to understand their energy, water and equipment at a glance — whether they're aboard or about to step off.",
  note: "No registration needed. The demo runs on simulated data for a fictional boat.",
};

export const benefits = [
  {
    title: "Understand energy and water",
    body: "See where power comes from and where it goes, how full the tanks are and how long the battery lasts at the current pace — with the assumptions spelled out.",
    icon: "bolt" as const,
  },
  {
    title: "See alerts that mean something",
    body: "Instead of raw numbers, James tells you what changed and why it matters: shore power lost, a sensor gone quiet, an anchor alarm. Stale data is never shown as current.",
    icon: "alert" as const,
  },
  {
    title: "Ask about your boat's systems",
    body: "Ask a question in plain language. Answers are based on current readings, recent events and notes about your boat, with the sources shown.",
    icon: "chat" as const,
  },
];

export const availableNow = [
  "Live overview of battery, charging, consumption, water and fridge",
  "Power flow and a time-to-reserve estimate that states its assumptions",
  "Meaningful events: shore power lost, sensors not updating, anchor alarms",
  "Plain-language system health, with an optional technical view",
  "Assistant that explains the current situation with traceable sources",
];

/** Built in v0.1 but not visible in the public demo; being tested on board. */
export const inTesting = [
  "Read-only connection to an existing Signal K server and Home Assistant",
  "Password-protected dashboard on the boat's own network",
];

export const planned = [
  "Notifications on your phone when something needs attention",
  "Secure access to your boat while you're away",
  "Longer history and trends",
  "More equipment and integrations",
];

export const localFirst = {
  title: "Runs on board. Works offline.",
  body: "James runs on a small computer on your boat and reads data from the systems already there — such as a Signal K server and Home Assistant — over the boat's own network. It doesn't replace your chart plotter or change your existing setup.",
  offline: ["Overview, energy, water and tank readings", "Events and alerts", "System health", "Local status summary"],
  online: ["AI assistant answers (optional, uses a cloud AI service)", "Remote access and phone notifications (planned)"],
};

export const status = {
  title: "Honest status: early development",
  body: "James is being built now. Version 0.1 is a read-only preview: it shows information but does not switch or configure anything on board. There is no release date or price yet. We're looking for a small number of boat owners to try it on their own boats.",
};

export const faq = [
  {
    q: "Is the demo real?",
    a: "The interface is the real James interface. The boat, its readings, events and reference notes are simulated for a fictional yacht called Saltwind, so you can try situations like a shore power failure safely.",
  },
  {
    q: "Does James need internet?",
    a: "No for the essentials. On board, James reads your boat's systems over the local network, so readings, events and system health keep working offline. The optional AI assistant needs an internet connection, and so will remote access and phone notifications when they arrive.",
  },
  {
    q: "Can James control my boat?",
    a: "No. Version 0.1 is strictly read-only. It cannot switch circuits, change settings or touch the autopilot.",
  },
  {
    q: "What do I need on board?",
    a: "Our reference setup is a small onboard computer running a Signal K server and Home Assistant. James connects to these read-only and leaves them unchanged. Tell us about your setup when you join the waiting list.",
  },
  {
    q: "Does the AI decide when to raise an alarm?",
    a: "No. Alarms and events are detected by James and your existing systems (for example the anchor alarm in Signal K). The assistant only explains; numbers and estimates are calculated by James itself.",
  },
  {
    q: "What happens with my email address?",
    a: "We store it to send you occasional updates about James, which you can stop at any time. We don't send it to marketing platforms. See the privacy notice for details.",
  },
];

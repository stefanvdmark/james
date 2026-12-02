/**
 * Editable homepage copy. Keep claims honest:
 * - availability labels must match what the code and the public demo really do
 *   (same vocabulary as content/roadmap.json);
 * - no prices, customer numbers, testimonials, certifications or guarantees;
 * - never imply that AI, remote access, phone notifications or failover work without
 *   internet or without the right router/hardware;
 * - no chart licences, native chart app, autopilot control or route synchronisation.
 */
import type { RoadmapStatus } from "@james/shared";

export const hero = {
  eyebrow: "Early development · read-only preview",
  title: "Meet James. More time sailing. A better understanding of your boat.",
  lead: "Bring navigation, anchor watch, energy and water into one onboard experience — with an assistant that helps you understand what needs attention.",
  audience:
    "For owners of cruising sail and motor boats who would rather spend less time checking systems and more time on the water.",
  note: "No registration needed. The demo runs on simulated data for a fictional boat.",
};

export type PillarIcon = "compass" | "anchor" | "bolt" | "signal" | "chat";

export interface Pillar {
  id: string;
  icon: PillarIcon;
  title: string;
  body: string;
  /** What exists today vs. what is planned, in roadmap vocabulary. */
  availability: { label: string; status: RoadmapStatus }[];
}

export const pillars: Pillar[] = [
  {
    id: "navigation",
    icon: "compass",
    title: "Navigation with OpenCPN",
    body: "James works alongside the OpenCPN chart plotter you already use. Today the onboard dashboard can link straight to your boat's OpenCPN display; deeper integration is something we are investigating. James does not replace your plotter, include chart licences or control the autopilot.",
    availability: [{ label: "Link from the onboard dashboard", status: "in_development" }],
  },
  {
    id: "anchor",
    icon: "anchor",
    title: "Anchor watch you can understand",
    body: "Your existing Signal K anchor alarm stays in charge of detection. James shows the radius, the distance from the anchor and any alarm clearly on board — no internet needed. Notifications on your phone are planned; they will depend on the boat's connection and the channels you set up.",
    availability: [
      { label: "On-board alarm view in the demo", status: "available_in_demo" },
      { label: "Phone notifications", status: "next" },
    ],
  },
  {
    id: "energy-water",
    icon: "bolt",
    title: "Energy and water",
    body: "See where power comes from and where it goes, how full the tanks are and how long the battery lasts at the current pace — with the assumptions spelled out. Trends and planning come next. Automatic optimisation is only something we are exploring, and would always be your choice.",
    availability: [
      { label: "Current insight in the demo", status: "available_in_demo" },
      { label: "Planning and trends", status: "next" },
      { label: "Optional automation", status: "exploring" },
    ],
  },
  {
    id: "connectivity",
    icon: "signal",
    title: "Connectivity and resilience",
    body: "The essentials keep working on board without internet, and James shows when a sensor or system has gone quiet instead of displaying old numbers as current. Next: seeing whether the boat itself is online, and a supported path to mobile or satellite backup. Real failover depends on your router, links and configuration — software alone can't create a second connection.",
    availability: [
      { label: "Offline operation and data freshness", status: "available_in_demo" },
      { label: "Connection status and backup links", status: "next" },
    ],
  },
  {
    id: "assistant",
    icon: "chat",
    title: "An assistant that explains what it sees",
    body: "Ask in plain language about current readings, recent events and notes about your equipment, with the sources shown. A local status summary always works on board; live AI answers are optional and need an internet connection. The assistant explains — it never decides when to raise an alarm.",
    availability: [
      { label: "Explanations in the demo", status: "available_in_demo" },
      { label: "Knowledge of your own equipment", status: "next" },
    ],
  },
];

export const localFirst = {
  title: "Runs on board. Works offline.",
  body: "James runs on a small computer on your boat and reads the systems already there — such as a Signal K server and Home Assistant — over the boat's own network. It doesn't replace your chart plotter or change your existing setup.",
  offline: ["Overview, energy, water and tank readings", "Events and alarms from your boat's systems", "System health and data freshness", "Local status summary"],
  online: ["AI assistant answers (optional, uses a cloud AI service)", "Remote access and phone notifications (planned)"],
};

export const storyTeaser = {
  title: "Why I started building James",
  quote:
    "I found myself spending a lot of time piecing that picture together. There were useful instruments and applications, but understanding the boat meant moving between them.",
  author: "Stefan van der Mark",
};

export const status = {
  title: "Honest status: early development",
  body: "James is being built now. The current version is a read-only preview: it shows information but does not switch or configure anything on board. There is no release date or price yet. We're looking for a small number of boat owners to try it on their own boats.",
};

export const faq = [
  {
    q: "Is the demo real?",
    a: "The interface is the real James interface. The boat, its readings, events and reference notes are simulated for a fictional yacht called Saltwind, so you can try situations like a shore power failure or a dragging anchor safely.",
  },
  {
    q: "Does James need internet?",
    a: "Not for the essentials. On board, James reads your boat's systems over the local network, so readings, events and system health keep working offline. The optional AI assistant needs an internet connection, and so will remote access and phone notifications when they arrive.",
  },
  {
    q: "Does James replace OpenCPN or my chart plotter?",
    a: "No. James is meant to sit alongside the navigation tools you already use. Today the onboard dashboard can link to your boat's OpenCPN display; it does not include charts or chart licences and does not plan or synchronise routes.",
  },
  {
    q: "Can James control my boat?",
    a: "No. James is strictly read-only today. It cannot switch circuits, change settings or touch the autopilot. Any future automation would be optional, limited and your explicit choice.",
  },
  {
    q: "Can James keep my boat online if the internet drops?",
    a: "Not on its own. Backup connectivity depends on your router and the mobile or satellite links available. James's goal is to show the connection status clearly and to support sensible backup setups — see the roadmap.",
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
    a: "We store it on our own server to send you occasional updates about James, which you can stop at any time. Emails are sent through Brevo, our email service provider. We don't sell your address or use it for advertising. See the privacy notice for details.",
  },
];

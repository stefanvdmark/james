---
title: "What anchor watch taught me about reliability"
slug: "what-anchor-watch-taught-me-about-reliability"
excerpt: "An anchor alarm is a small piece of software with a large responsibility. Thinking about it carefully shaped how James handles alarms, notifications and trust."
categories: ["Anchoring", "Development updates"]
metaDescription: "How anchor watch shaped James: a dependable local alarm, honest notifications that depend on connectivity, and knowing when the boat last reported in."
---

Travelling by boat, the anchor alarm became one of the things I paid repeated attention to. Not because of any single night, but because of what it represents: a small piece of software that you trust to watch while you sleep, cook or go ashore.

Thinking about that trust changed how I approach James more than any other feature.

## The alarm needs a local foundation

An anchor watch compares the boat's position with the position of the anchor and raises an alarm when the boat moves outside a chosen radius. On many boats this already exists: for example as an anchor alarm plugin in a Signal K server.

James does not replace that. The existing plugin remains the source of the alarm. James reads the anchor watch status, the configured radius and the current distance from the anchor, and shows the plugin's alarms as clear events. It does not run its own detection and does not change the anchor settings.

That division is deliberate. The part that decides whether there is an alarm should be simple, local and independent of everything else. It should not depend on an internet connection, a cloud service or an AI model. James's assistant can help explain what is happening, but it is never part of deciding whether an alarm is raised.

## A local alarm and a remote notification are different things

On board, an alarm can sound and show on a screen without any connection to the outside world. Away from the boat, things are different. A notification on your phone needs a route from the boat to the internet, a working notification channel, and a phone that can receive it.

Those are separate links in a chain, and each of them can fail. Presenting remote notifications as if they were as dependable as a local alarm would give a false sense of security. So in James they are described separately:

- **Local alarms** come from the boat's own systems and work without internet.
- **Remote notifications** are planned, and their delivery will depend on connectivity and on the notification channels that are configured.

## When did the boat last report in?

Checking the boat remotely raises a quieter question: is what I am looking at current? A screen that shows the boat comfortably inside its swing circle is only reassuring if you know when that position was reported.

That is why freshness is part of every reading in James. A value that has not been refreshed is shown as stale, greyed out and labelled — never as a confident green. When a source disconnects, its readings are all marked stale at once. A calm-looking dashboard that has silently stopped updating is worse than one that clearly says it does not know.

## Try it in the demo

The public demo includes an *Evening at anchor* scenario. You can simulate the anchor dragging, skip ahead a minute and see how the alarm appears, alongside the distance and radius at the time. Everything there is simulated and labelled as such — it is a way to see the experience, not a test of real equipment.

## What comes next

Making anchor events understandable on board, and offering remote notifications with honest delivery expectations, is one of the next steps on the [roadmap](/roadmap). The detection itself will stay with the tools that already do it well.

If anchor watch is something you think about on your own boat, I would like to hear how you use it. You can [join the waiting list](/#waitlist) and tell us about your setup.

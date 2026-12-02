---
title: "Why a boat dashboard needs to work without the internet"
slug: "why-a-boat-dashboard-needs-to-work-without-the-internet"
excerpt: "On a boat, the internet connection comes and goes. A dashboard is only trustworthy when it keeps working on board and is honest about what it can currently see."
categories: ["Connectivity", "Development updates"]
metaDescription: "Why James runs on board, what keeps working when the connection drops, and how it avoids showing old readings as if they were current."
---

On land, it is easy to treat the internet as something that is simply there. On a boat it is a resource with its own moods. Coverage changes along a coastline, a data bundle runs out, a router needs a restart, or you simply anchor somewhere quiet. If the place where you check your batteries, tanks and alarms depends on that connection, it disappears at exactly the moments you want it most.

That is the main reason James is designed to run on board.

## The essentials stay on the boat

James runs on a small computer on the boat and reads the systems that are already there — such as a Signal K server and Home Assistant — over the boat's own network. Those readings never need to leave the boat to be useful. The overview, energy and water readings, events and system health keep working without an internet connection, and so does the local status summary, which James generates from current readings without any AI service.

Some things do need a connection, and it is better to say so plainly than to discover it at an awkward moment:

- **The optional AI assistant.** It uses a cloud AI service to answer questions in plain language. When there is no connection, it says it is unavailable; the local status summary keeps working.
- **Being away from the boat.** Remote access and notifications on your phone are planned, and they will always depend on the boat having a route to the outside world.

## Knowing what is current

Working offline is only half of it. A dashboard can be online and still mislead you, because a number on a screen says nothing about when it was measured.

James treats freshness as part of every reading. Each measurement carries the time it was observed and the time James received it, and it is marked as *stale* when it has not been refreshed within its expected interval. Stale readings are shown greyed out and labelled — never in the reassuring green of a healthy value.

A few details turned out to matter more than I expected:

- **When a data source disconnects**, every reading that came from it is marked stale at once, and James records a single "connection lost" event instead of a flood of separate warnings.
- **After a reconnect**, some systems resend their last known state. James ignores observations that are not newer than what it already had, so old cached data does not suddenly look fresh.
- **Zero is a real value.** A battery current of 0 A is a reading, not an absence of one. Missing, unavailable and stale are shown as such.

You can see this in the demo's *Sensor connection lost* scenario: disconnect the fridge sensor and watch the reading turn stale and then recover.

## Connectivity is a system, not a feature

It is tempting to promise that a boat will always be reachable. That would not be honest. Whether the boat can fall back to a mobile or satellite link depends on the router, the links available and how they are configured. Software running on the boat cannot create a second internet connection on its own.

What James can do is make the situation visible. Knowing whether the boat can currently reach the outside world, and what still works if it cannot, is already a large part of feeling in control. Showing connection status and supporting a sensible backup path is on the [roadmap](/roadmap), with the router and hardware dependencies spelled out.

## What this means in practice

The principle is simple to state: the boat should not need the internet to tell you about itself. In practice it shapes many small decisions — where James runs, how it labels a reading, which functions may depend on a cloud service and which may not.

If you want to see how this feels, [explore the demo](/demo/). It runs on simulated data for a fictional boat, and it shows the same freshness rules James uses on board.

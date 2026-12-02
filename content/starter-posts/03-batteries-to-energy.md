---
title: "From watching batteries to managing energy onboard"
slug: "from-watching-batteries-to-managing-energy-onboard"
excerpt: "A surprising amount of time on board goes into checking batteries, charging and water. James starts by making that picture understandable — and only then looks at planning."
categories: ["Energy", "Development updates"]
metaDescription: "How James approaches energy on board: understand the current situation first, then plan with visible assumptions, and only later consider optional, owner-approved automation."
---

When you live with a boat's systems, a surprising amount of attention goes into energy. Is the battery charging the way it should? How much did the fridge, the lights and the laptop use today? How much water is left, and how long will it last at this pace?

None of these questions is difficult on its own. What takes time is piecing the answers together from different displays and applications, and remembering what you saw earlier so you can tell what has changed.

## Step one: make the current situation understandable

The first thing James does is bring that picture into one place. In the demo you can see where power comes from and where it goes, the battery's state of charge, current consumption and the fresh water level, all with their freshness clearly shown.

James also calculates a small number of estimates itself — not with an AI model, but in code with stated assumptions. The clearest example is *time until reserve*: how long the house battery would last before reaching the reserve level set for the boat. It only appears when the inputs make sense:

- it needs ten minutes of continuous battery current readings;
- it is not shown while shore power is connected, or when the battery has been charging recently;
- it assumes consumption stays at the recent average, uses the configured capacity, and ignores ageing, temperature and any charging still to come.

Those assumptions are listed next to the estimate. A number that hides its assumptions invites more trust than it deserves.

## An idea from work: *slim sturen*

In my work I came across smart energy management — *slim sturen*, as we call it in Dutch. It is about coordinating demand with the energy that is available and with timing: using energy when it is there, and letting things that can wait, wait.

That idea stayed with me, because on a boat these are everyday questions. What is coming in from solar or the alternator? What is being used? What can sensibly wait until tomorrow morning, or until the engine is running? It is a source of inspiration for James, not something James does today.

## Step two: planning, with assumptions in view

The next step on the [roadmap](/roadmap) is energy and water planning: trends over time and estimates that help answer practical questions, such as how much you can comfortably use tonight. The rule stays the same — every estimate shows what it is based on, so you can judge whether it fits your situation.

## Step three, maybe: optional automation

Over time, carefully tested and optional automation could take some repetitive decisions off your hands. This is explicitly something we are *exploring*, not something James does. Version 0.1 is read-only: it does not switch circuits, change settings or control any equipment.

If automation arrives, it will be on the owner's terms — with explicit choices about what may be switched, clear boundaries, and validation before anything controls equipment on a real boat.

## Seeing it for yourself

The demo's *Shore power lost* scenario shows the energy side well: disconnect shore power, watch the boat switch to battery, and see the estimate appear once there is enough data.

[Explore the demo](/demo/), and if energy management takes up too much of your attention on board, [join the waiting list](/#waitlist) and tell us about your setup.

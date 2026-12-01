---
id: sensors-and-freshness
title: Sensors, connections and data freshness
tags: sensor, stale, unavailable, missing, zigbee, connection, battery, signal, freshness, offline
---

## Fresh, stale, unavailable and missing
James labels every reading. "Up to date" means a recent reading arrived. "Not updating" (stale) means James still has a last value but no new reading arrived within the expected time, so that value may no longer be true. "Unavailable" means the source itself reports that it has no valid reading. "No data" means James never received a reading. A reading of zero is a real measurement and is not the same as any of these.

## Why a wireless sensor stops updating
Saltwind's fridge and cabin sensors are battery-powered Zigbee sensors connected through Home Assistant. Common reasons for a sensor to go quiet are a flat sensor battery, the sensor being out of radio range (a metal fridge box weakens the signal), interference, or the Zigbee coordinator having restarted. The rest of the system can keep working normally while one sensor is silent.

## What to check
Check the sensor battery, whether the sensor has moved, and whether other Zigbee devices still report. Restarting the coordinator can help after an update. Until the sensor reports again, use a different way to confirm the value, for example a simple fridge thermometer.

## What James does with old values
James never shows an old value as current. When a source reconnects and replays an old cached value, James keeps it marked as not updating until a genuinely new observation arrives.

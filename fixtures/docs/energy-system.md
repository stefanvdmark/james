---
id: energy-system
title: Saltwind energy system
tags: battery, charging, shore power, solar, consumption, soc, voltage
---

## Overview
Saltwind's house bank is 400 Ah of LiFePO4 at 12.8 V nominal. It is charged by a 40 A shore power charger when the boat is plugged in at a marina, and by a 380 W solar array through an MPPT controller. All DC consumers (fridge, instruments, lights, water pump, onboard computer) draw from the house bank.

## Reading the battery numbers
A positive battery current means the bank is charging; a negative current means it is supplying the boat. State of charge comes from the battery monitor, which counts current in and out. Voltage alone is a poor guide for LiFePO4 because the voltage curve is very flat between roughly 20% and 90% charge.

## Reserve level
The owner of Saltwind prefers to recharge before the bank reaches 20% state of charge. James uses this reserve level for its time-to-reserve estimate. It is a preference, not a hard limit of the battery.

## What happens when shore power is lost
When shore power disappears, the charger stops. Consumers that were effectively running on shore power through the charger are now supplied by the battery, so the battery current turns from charging to discharging. Nothing on board switches off by itself. The practical questions are whether the loss is expected (for example unplugging before departure) and how long the battery can carry the current consumption.

## Typical consumption
At anchor in the evening, typical consumption on Saltwind is 60–110 W: the fridge compressor cycles on and off, the instruments and onboard computer run continuously, and cabin lights add a little. The water pump runs briefly when a tap is opened.

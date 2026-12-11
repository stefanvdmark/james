# Data mapping — metrics, Signal K paths and Home Assistant entities

James shows a fixed catalogue of **metrics**. Each metric is bound to exactly **one** source:
a Signal K path or a Home Assistant entity. The binding lives in the `mapping` section of
`james.config.json` (or in a separate file referenced by `"mapping": "mapping.json"`). The
Settings page shows the active mapping; `check-config` validates it.

## Units

Signal K delivers SI units; James converts once for display.

| Quantity | Source unit | Shown as |
| --- | --- | --- |
| speed | m/s | knots (kn), 1 decimal |
| bearing (COG, heading, wind direction) | rad, 0…2π | degrees 000–359 with T (true) or M (magnetic) |
| relative angle (AWA, TWA) | rad, −π…π (negative = port) | degrees 0–180 with P / S |
| depth, distance | m | m (1 decimal below 10 m) |
| temperature | K | °C |
| ratio (state of charge, humidity, tank level) | 0…1 | % |
| voltage / current / power | V / A / W | V (2 decimals) / A / W |
| duration | s | h min |
| position | decimal degrees | degrees and decimal minutes |

Home Assistant values are converted from the entity's own `unit_of_measurement`
(°C, °F, K; %; V, mV; A, mA; W, kW; kn, m/s, km/h; m, ft …). A value with a missing or
unexpected unit is shown as **invalid**, never guessed. For an attribute (instead of the state),
give the unit explicitly with `"unit"`.

## Metric catalogue

| Metric id | Label | Quantity | Default Signal K path | Stale after |
| --- | --- | --- | --- | --- |
| `navigation.position` | Position | position | `navigation.position` | 10 s |
| `navigation.speedOverGround` | Speed over ground | speed | `navigation.speedOverGround` | 10 s |
| `navigation.speedThroughWater` | Speed through water | speed | `navigation.speedThroughWater` | 10 s |
| `navigation.courseOverGroundTrue` | Course over ground | bearing | `navigation.courseOverGroundTrue` | 10 s |
| `navigation.courseOverGroundMagnetic` | Course over ground (magnetic) | bearing | `navigation.courseOverGroundMagnetic` | 10 s |
| `navigation.headingTrue` | Heading (true) | bearing | `navigation.headingTrue` | 10 s |
| `navigation.headingMagnetic` | Heading (magnetic) | bearing | `navigation.headingMagnetic` | 10 s |
| `performance.velocityMadeGood` | Velocity made good | speed | `performance.velocityMadeGood` | 10 s |
| `environment.wind.speedApparent` | Apparent wind speed | speed | `environment.wind.speedApparent` | 10 s |
| `environment.wind.angleApparent` | Apparent wind angle | relativeAngle | `environment.wind.angleApparent` | 10 s |
| `environment.wind.speedTrue` | True wind speed | speed | `environment.wind.speedTrue` | 10 s |
| `environment.wind.angleTrueWater` | True wind angle (water) | relativeAngle | `environment.wind.angleTrueWater` | 10 s |
| `environment.wind.angleTrueGround` | True wind angle (ground) | relativeAngle | `environment.wind.angleTrueGround` | 10 s |
| `environment.wind.directionTrue` | True wind direction | bearing | `environment.wind.directionTrue` | 10 s |
| `environment.depth.belowTransducer` | Depth below transducer | depth | `environment.depth.belowTransducer` | 10 s |
| `environment.depth.belowKeel` | Depth below keel | depth | `environment.depth.belowKeel` | 10 s |
| `environment.depth.belowSurface` | Depth below surface | depth | `environment.depth.belowSurface` | 10 s |
| `environment.water.temperature` | Sea temperature | temperature | `environment.water.temperature` | 120 s |
| `navigation.anchor.state` | Anchor watch | text | `navigation.anchor.state` | 600 s |
| `navigation.anchor.position` | Anchor position | position | `navigation.anchor.position` | 600 s |
| `navigation.anchor.currentRadius` | Distance from anchor | distance | `navigation.anchor.currentRadius` | 30 s |
| `navigation.anchor.maxRadius` | Alarm radius | distance | `navigation.anchor.maxRadius` | 600 s |
| `navigation.anchor.bearingTrue` | Bearing to anchor | bearing | `navigation.anchor.bearingTrue` | 30 s |
| `notifications.navigation.anchor` | Anchor alarm | notification | `notifications.navigation.anchor` | 86400 s |
| `energy.battery.house.voltage` | House battery voltage | voltage | `electrical.batteries.house.voltage` | 60 s |
| `energy.battery.house.current` | House battery current | current | `electrical.batteries.house.current` | 60 s |
| `energy.battery.house.stateOfCharge` | House battery state of charge | ratio | `electrical.batteries.house.capacity.stateOfCharge` | 120 s |
| `energy.battery.house.timeRemaining` | Time remaining | duration | `electrical.batteries.house.capacity.timeRemaining` | 120 s |
| `energy.solar.power` | Solar production | power | `electrical.solar.main.panelPower` | 120 s |
| `energy.shore.connected` | Shore power | boolean | — (map explicitly) | 300 s |
| `climate.saloon.temperature` | Saloon temperature | temperature | — (map explicitly) | 3600 s |
| `climate.saloon.humidity` | Saloon humidity | ratio | — (map explicitly) | 3600 s |
| `water.fresh.level` | Fresh water | ratio | `tanks.freshWater.0.currentLevel` | 600 s |
| `water.waste.level` | Holding tank | ratio | `tanks.blackWater.0.currentLevel` | 600 s |

"Stale after" is how long a value stays *live* without a new observation. Zigbee climate
sensors report on change (often every few minutes), hence the long threshold; navigation data
must be continuous.

## Configuration

```jsonc
"mapping": {
  "signalk": {
    "useStandardPaths": true,           // bind every metric that has a default path
    "metrics": {                         // override paths, select a $source, change thresholds
      "navigation.headingTrue": { "path": "navigation.headingTrue", "source": "can0.115", "staleAfterSec": 5 },
      "energy.battery.house.voltage": { "path": "electrical.batteries.279.voltage" }
    },
    "exclude": ["environment.depth.belowSurface"]   // hide metrics the boat does not have
  },
  "homeassistant": {
    "metrics": {
      "climate.saloon.temperature": { "entityId": "sensor.saloon_climate_temperature", "staleAfterSec": 3600 },
      "climate.saloon.humidity":    { "entityId": "sensor.saloon_climate_humidity" },
      "energy.shore.connected":     { "entityId": "binary_sensor.shore_power" }
    }
  },
  "extraMetrics": [                      // additional sensors, e.g. another cabin
    { "id": "climate.forepeak.temperature", "label": "Forepeak temperature", "short": "FWD",
      "quantity": "temperature", "category": "climate", "staleAfterSec": 3600 }
  ]
}
```

Rules:

- A Home Assistant binding replaces the default Signal K path for that metric.
- Binding the same metric explicitly to both sources is a configuration error.
- When several devices publish one Signal K path, set `source` to the `$source` to use
  (Signal K admin → Data Browser shows it); other sources are ignored.
- Entity ids must be valid Home Assistant ids (`domain.object_id`).

## The boat today

| Data | Source | Status |
| --- | --- | --- |
| Position, SOG, COG, heading, wind, depth, STW | Signal K (NMEA 0183/2000 as configured in OpenPlotter) | Mapped by default; shown as *waiting* until Signal K has the path |
| Anchor alarm | Signal K, Hoeken's Anchor Alarm plugin (`navigation.anchor.*`, `notifications.navigation.anchor`) | Mapped by default |
| Saloon temperature / humidity | Zigbee sensor `saloon_climate` → Zigbee2MQTT → Home Assistant | Mapped in the example config to `sensor.saloon_climate_temperature` / `_humidity` — **verify the ids with `discover-ha`** |
| House battery (Victron BMV-712) | Not connected yet | Default paths `electrical.batteries.house.*`. The Victron Signal K plugins usually publish under a numeric id (e.g. `electrical.batteries.279.*` or `.256.*`): when connected, look it up in the Data Browser and override the four `energy.battery.house.*` paths |
| Solar | Not connected | `electrical.solar.main.panelPower` by default; override when a charger publishes |
| Shore power | No source | Map a Home Assistant binary sensor or a Signal K path when available |
| Tanks | Not connected | `tanks.freshWater.0.currentLevel`, `tanks.blackWater.0.currentLevel` |

## Hoeken's Anchor Alarm — how James reads it

| Signal K path | Used for |
| --- | --- |
| `navigation.anchor.state` | `on` / `off`. Published by the plugin when an anchor is set or raised and re-sent every 5 min while set |
| `navigation.anchor.position` | anchor position (swing circle) |
| `navigation.anchor.currentRadius` | distance between boat and anchor |
| `navigation.anchor.maxRadius` | alarm radius (circle zones only; `null` for other zone shapes) |
| `navigation.anchor.bearingTrue` | bearing from boat to anchor |
| `notifications.navigation.anchor` | alarm state (`normal`, `warn`, `alarm`, `emergency`) and message |

Headline logic (display only): an active non-normal notification → *Anchor alarm: …*; state
`off` → *Anchor watch is off — nothing is monitoring the anchor*; plugin running (its
"Started" notification) but no state yet → *No anchor set*; state `on` with stale or missing
GPS → *Anchor watch is on, but GPS data is not current*; state `on` with live GPS →
*Anchor watch active in Signal K*. In demo mode every headline is prefixed *Demo data*.

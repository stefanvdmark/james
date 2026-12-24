# My Boat (experiment)

A map of what is on board: which equipment there is, where it is, and what depends on what. The owner
taps equipment, James draws a first diagram, and the owner corrects it. It works without internet and
without any plugin. It is **off by default** (`experiments.boatModel`).

My Boat describes the boat. It does not switch or control anything, and it does not check electrical safety.

| Equipment | Draft | Plan | 3D |
| --- | --- | --- | --- |
| ![](screenshots/boat-equipment-phone.png) | ![](screenshots/boat-draft-phone.png) | ![](screenshots/boat-plan-phone.png) | ![](screenshots/boat-3d-phone.png) |

![The drawing of the Bavaria 39 Cruiser in the preview](screenshots/boat-choose-ipad.png)

## Try it on a computer

Needs Node.js 24 and pnpm (see [README.md](README.md)).

```bash
pnpm install
pnpm build:marine
mkdir -p tmp-my-boat
cat > tmp-my-boat/james.config.json <<'JSON'
{ "vessel": { "name": "My boat" }, "auth": { "mode": "none" },
  "signalk": { "enabled": false }, "homeassistant": { "enabled": false }, "vnc": { "enabled": false },
  "experiments": { "boatModel": true } }
JSON
JAMES_CONFIG=tmp-my-boat/james.config.json JAMES_DATA_DIR=tmp-my-boat/data node apps/marine-server/dist/server.mjs
```

- Your own map: <http://127.0.0.1:8090/systems/boat>. It is also on Overview until you finish or dismiss it,
  and always under Systems.
- The example boat, Lento y contento: <http://127.0.0.1:8090/systems/boat?example=1>. It needs
  `demo.enabled` (on by default), has its own data file and never mixes with the owner's map. James in demo
  mode (`?demo=1`) also shows the example.
- To start over, stop James and delete `tmp-my-boat`.

## Switch on, switch off

Set `"experiments": { "boatModel": true }` in `james.config.json` and restart James. Set it to `false` and
restart to switch it off: the page, the cards and the API are gone, and the data stays on disk for later. An
older James release ignores both the setting and the data, so `uninstall.sh --previous` works as usual.

To remove the data as well, delete `boat/` in `JAMES_DATA_DIR` (on the Pi `/var/lib/james-interface/boat/`).

## What is a fact, and what is a guess

| Shown as | Meaning |
| --- | --- |
| Confirmed, solid line | The owner said so: an answer, a hand-made connection, or an accepted sentence |
| Suggested, dashed line | A rule or an import proposes it. The reason is in the equipment panel |
| Unknown, dotted line | Something needs power, and James does not know from where |

Saving a draft confirms nothing. A rejected suggestion is kept as rejected and does not come back, not after a
new import either. A suggestion whose reasons disappear is withdrawn; a confirmed fact never is.

Rules only suggest what nearly always holds: panels feed the solar controller, the controller and the shore
charger charge the only house battery, the inverter and the distribution panel run from it, fixed 12 V equipment runs
from the panel, cameras use the only internet source. With two batteries James asks instead. James never assumes what
powers Starlink or cameras, and without a panel on the map it does not assume it for other equipment. The rules are in `packages/marine/src/boat/rules.ts`.

**What depends on this?** follows the connections from one item. It keeps confirmed and possible effects apart,
and losing internet apart from losing power. It is worked out from the map; James does not measure it.

## Who owns which data

| Data | Source of truth | James does |
| --- | --- | --- |
| What the owner says | `JAMES_DATA_DIR/boat/owner.json` | reads and writes |
| Devices, places and cables in Signal K Wiring | the plugin | reads on request, never writes |
| Boat drawings | `packages/boat-catalogue/templates`, shipped with James | reads; pinned by id and version |
| Live values (battery, tank) | Signal K, Home Assistant | shows them next to the item, never stores them in the map |

The data stays on board. No step in My Boat sends anything to the internet. "Remember that I want this
drawing" only saves the model name in the owner's own file.

## Import from Signal K Wiring

Needs `signalk.enabled` and the [Signal K Wiring](https://github.com/BoatHacks/signalk-wiring) plugin. James sends `GET` requests to
`/signalk/v2/api/resources/wiringDevices`, `wiringWireRuns` and `wiringBackbones`, using the
`signalkToken` from `secrets.json` if Signal K needs one. Read access is enough. The token never reaches the browser.

1. My Boat shows what it found, on the equipment step or behind the **Signal K Wiring** button.
2. Untick what you do not want. When something looks like an item you already added, James asks whether it is the same.
3. Everything imported is "not confirmed" until you say so.

A second import adds nothing twice. Your own corrections stay; if the plugin has a different new value, James shows
both and you choose. Equipment that disappears from the plugin stays on the map, marked with the date. If the plugin
is absent, unreachable, incompatible or refuses access, the map keeps working and James says what is wrong.

- A cable without recorded conductors stays "contents unknown". The plugin itself counts it as one positive wire; James does not.
- The plugin does not document which side of the boat its positive `y` is. Imported positions appear on the plan only
  after the owner says so under **Line up imported positions**. The original numbers are kept.

## Tell James

A sentence reader that works offline, in English. It is not an AI and says so. Examples:

- "The inverter is under the chart table"
- "The cameras use Starlink for internet but have their own power supply"
- "Starlink uses the inverter", "We have five solar panels on the arch", "The solar controller charges the house battery"

James first shows what it would change and what it would replace. Nothing changes before **Yes, change it**, and it can
be undone. When a name fits several items it asks which one. A sentence it cannot read can be saved as a note.
`TellProvider` in `packages/marine/src/boat/tell.ts` is the place for another reader later; one that sends text off the
boat has to declare that, and none does now.

## Saving, two devices, undo

Every change is saved at once with a revision number. When two people edit, the second gets the newer map and can apply
their own change again; nothing is overwritten silently. **Changes and undo** lists the last 50 changes (200 are kept).
Undo reverses one change. It refuses when the same thing was changed again later.

### Recovering the map

- **Start again** keeps the old map as `owner.<date and time>.bak.json` next to `owner.json`. To restore it, stop James, copy
  that file over `owner.json`, keep the owner and mode of the file, and start James.
- If `owner.json` cannot be read, James does not touch it and shows an error. Restore a copy, or move the file away to
  start empty.
- For a backup, copy the `boat/` folder.

## Data model

Types: `packages/marine/src/boat/model.ts`. Validation on load and on every request: `schema.ts` in the same folder.
The file has `schema: "james.boat"`, `version: 1`, a random `id` (never derived from the boat's name) and a `revision`.

| Part | Content |
| --- | --- |
| `vessel`, `template` | name, model text, year; pinned drawing id and version, and whether the owner was sure |
| `devices[]` | kind, name, quantity, model, notes, review, evidence, import source; `location`, `position` and `diagram` are separate |
| `connections[]` | `power`, `charge`, `internet`, `network` or `water`, from and to, review, evidence. `from: null` means "a supply that is not on the map" |
| `cables[]` | recorded cables from the plugin, with their route. Separate from `connections` |
| `conflicts`, `ignoredSources`, `alignment` | state of the import |
| `deferred`, `notes`, `modelRequests`, `wizard` | skipped questions, notes, requested drawings, progress |

Positions are metres in the boat's own frame: `x` forward from the transom, `y` positive to port, `z` up from the
waterline. An unknown axis stays `null`. Every drawing has a scale for the top and side view, so pixels are never stored as metres.

API: [API.md](API.md#my-boat-experiment--apiv1boat).

## Boat drawings

| Drawing | Accuracy |
| --- | --- |
| Bavaria 39 Cruiser, 3 cabins and 2 heads, 2005–2007 | **Approximate.** Length, beam and draft are published figures. Which side the rooms are on, the furniture and the proportions of hull and rig follow two layout drawings the product owner supplied. Nothing was measured on board |
| Sailing yacht, general outline (10.5 m) | Not a drawing of any boat |

"Bavaria 39" was used for several generations. James asks "Does this look like your boat?" and offers "I'm not sure" and a
general outline. James never changes the chosen drawing or its version by itself. When the owner changes it, equipment and
connections stay, and places that do not exist in the new drawing are listed for review.

A drawing can hold the interior (`fixtures`), the rig (`rig`) and the deck house and windows (`profile`), all in metres. Plan, the
preview and 3D draw them with James' own symbols. All three are optional: without them James shows the outline and the zones.
Under **From the side**, "Show the whole mast" makes room for equipment high up, such as radar or a wind sensor.

### Adding a drawing (maintainers)

This runs on a developer's computer, never on the boat.

```bash
alias catalogue='pnpm --filter @james/boat-catalogue catalogue'
catalogue list
catalogue ingest --model "Example 40" --url https://www.example.com/layout   # find reference drawings
catalogue draft my-specs.json --out my-boat.json                             # outline and rig from the main dimensions
catalogue import my-boat.json                                                # after review
```

1. **Main dimensions.** Copy `packages/boat-catalogue/specs/example.json` and fill in length, waterline, beam, draft and the rig
   measures I, J, P and E, in metres or feet, with the source. `draft` makes a hull and a rig of that size. Specifications say nothing
   about the layout, so the draft has general rooms, no furniture and status `needs-review`.
2. **Layout.** A person places the real rooms and furniture, using a layout drawing as a reference, and checks the result.
3. **Review.** Set `review.status` to `approved`, with name and date. `import` validates the file and refuses to overwrite an existing
   version: a correction is a new version. `pnpm build:marine` packages approved drawings only.

`ingest` checks the catalogue first. It fetches only hosts listed in `sources.json`, respects `robots.txt`, limits size and time, and
refuses private network addresses and unsafe redirects. It saves **references** (page, link, attribution, reuse status) in
`candidates/`, never the pictures themselves. `--file` reads a saved page instead.

### SailboatData.com and similar sites

That a drawing or a database is online does not mean it may be copied. The [legal page of SailboatData.com](https://sailboatdata.com/legal/)
(read 2026-12-24) forbids automated access and "downloading parts or all of the database". It is therefore listed in `sources.json` as
`"access": "manual"`: the command never contacts it. For now a person looks up a single boat and types its main dimensions into a
specification file, preferably from the builder's own documents.

With a written licence, the export can be converted to the same specification format. Then set `"reuse": "permitted"` for the host
and use `"obtained": "licensed"` in the files; `draft` refuses that value while no permission is recorded. An importer for their export
format does not exist yet, because the format is not known.

The Müller brochure of the Bavaria 39 Cruiser is stored as a link only. The owner's two drawings are not in the repository.

`JAMES_CATALOGUE_DIR` points James to another folder with approved templates, for testing.

## Checks

```bash
pnpm test                                   # model, rules, reader, import, server, catalogue
pnpm build:marine && pnpm test:e2e:marine   # owner journeys on a phone and an iPad size
```

Results and limits: [TEST-REPORT.md](TEST-REPORT.md#my-boat-experiment-2026-12-22-updated-2026-12-24).

## What comes next

See [ROADMAP.md](ROADMAP.md#experiment--my-boat). A shared online catalogue does not exist. If it comes, it is opt-in: the
owner sees exactly what would be sent (model and variant, no boat name, equipment or place), a person reviews each drawing,
and boats receive versioned files that also work offline.

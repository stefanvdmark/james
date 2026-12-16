/**
 * Parser for the GPX files the OpenCPN Weather Routing plugin (1.15.x) writes
 * with "Export Route" into <data dir>/plugins/weather_routing/PlannedRoutes/.
 *
 * Verified against weather_routing_pi WeatherRouting::ExportRoute and
 * navobj_util.cpp (master, 1.15.19):
 *  - <rte><name>WXRoute_MM-DD-YY_HH-MM_<Start>_<End></name>, extensions
 *    opencpn:guid, opencpn:start, opencpn:end, opencpn:planned_departure
 *    ("YYYY-MM-DDTHH:MM:SSZ", UTC).
 *  - <rtept lat lon><name>WX-Route-Point-xxxx-N</name>, extension
 *    <opencpn:rte_properties planned_speed="VMG of the leg into this point, kn"
 *    etd="time of the PREVIOUS computed position, local wall time, no zone"/>.
 *  - No <time> elements. The last element is "Weather Route Destination"
 *    without etd.
 *
 * The file is machine-written by pugixml, so a small tolerant extractor is
 * enough; no XML dependency. Unknown or malformed input yields warnings, never
 * invented values.
 */
import { routeLengthNm, summarisePlanned, type PlannedWeatherRoute } from "@james/marine";

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function xmlDecode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENT[e.toLowerCase()] ?? m;
  });
}

const tag = (xml: string, name: string): string | null => {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? xmlDecode(m[1]!.trim()) : null;
};
const attr = (openTag: string, name: string): string | null => {
  const m = openTag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`));
  return m ? xmlDecode(m[2] ?? m[3] ?? "") : null;
};

/** "2026-12-16T08:00:00" without zone → the same wall-clock digits as if UTC (epoch ms). */
function wallAsUtc(s: string): number | null {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return null;
  return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!);
}

export interface ParsedGpxRoute {
  name: string;
  guid: string | null;
  start: string;
  end: string;
  departure: number | null;
  points: { lat: number; lon: number; name: string; etdWall: string | null; legSpeedKn: number | null }[];
}

export function parseGpxRoute(xml: string): ParsedGpxRoute | null {
  const rte = xml.match(/<rte(?:\s[^>]*)?>([\s\S]*?)<\/rte>/);
  if (!rte) return null;
  const body = rte[1]!;
  const head = body.split(/<rtept[\s>]/)[0]!;
  const points: ParsedGpxRoute["points"] = [];
  const re = /<rtept(\s[^>]*)?>([\s\S]*?)<\/rtept>|<rtept(\s[^>]*?)\/>/g;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    const open = m[1] ?? m[3] ?? "";
    const inner = m[2] ?? "";
    const lat = Number(attr(open, "lat"));
    const lon = Number(attr(open, "lon"));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 360) continue;
    const props = inner.match(/<opencpn:rte_properties(\s[^>]*)\/?>/);
    const speed = props ? Number(attr(props[1]!, "planned_speed")) : NaN;
    points.push({
      lat,
      lon: lon > 180 ? lon - 360 : lon,
      name: tag(inner, "name") ?? "",
      etdWall: props ? attr(props[1]!, "etd") : null,
      legSpeedKn: Number.isFinite(speed) && speed >= 0 ? speed : null,
    });
  }
  const dep = tag(head, "opencpn:planned_departure");
  const depMs = dep ? Date.parse(dep) : NaN;
  return {
    name: tag(head, "name") ?? "",
    guid: tag(head, "opencpn:guid"),
    start: tag(head, "opencpn:start") ?? "",
    end: tag(head, "opencpn:end") ?? "",
    departure: Number.isFinite(depMs) ? depMs : null,
    points,
  };
}

/**
 * Turn an exported weather route into per-point times:
 *  - point j's time is the etd recorded on point j+1;
 *  - the etd is local wall time; its zone offset is calibrated from point 1,
 *    whose etd is the start time, which also is planned_departure (UTC);
 *  - the last computed position's time = previous time + leg length / leg
 *    speed (the plugin computed that speed exactly this way).
 */
export function plannedFromGpx(file: string, mtime: number, xml: string): PlannedWeatherRoute | null {
  const r = parseGpxRoute(xml);
  if (!r || r.points.length < 2) return null;
  const warnings: string[] = [];
  const n = r.points.length;
  const times: (number | null)[] = new Array(n).fill(null);
  const firstEtd = r.points[1]?.etdWall ? wallAsUtc(r.points[1].etdWall) : null;
  let offset: number | null = null;
  if (firstEtd !== null && r.departure !== null) {
    offset = firstEtd - r.departure;
    // Real zone offsets are whole quarter hours within ±14 h.
    if (Math.abs(offset) > 14 * 3600_000 || offset % (15 * 60_000) !== 0) {
      warnings.push("Point times in the export do not match its departure time; times are not shown.");
      offset = null;
    }
  } else warnings.push("The export has no departure or point times.");
  if (offset !== null) {
    for (let j = 0; j < n - 1; j++) {
      const w = r.points[j + 1]!.etdWall;
      const t = w ? wallAsUtc(w) : null;
      times[j] = t === null ? null : t - offset;
    }
    // Last computed position (the one before the destination marker, or the destination itself).
    const destIsMarker = !r.points[n - 1]!.etdWall;
    const lastComputed = destIsMarker ? n - 2 : n - 1;
    if (lastComputed >= 1 && times[lastComputed] === null) {
      const a = r.points[lastComputed - 1]!;
      const b = r.points[lastComputed]!;
      const v = b.legSpeedKn;
      const prev = times[lastComputed - 1];
      const d = routeLengthNm([a, b]);
      if (prev !== null && prev !== undefined && v !== null && v > 0.01 && d !== null) times[lastComputed] = prev + (d / v) * 3600_000;
    }
    if (destIsMarker) warnings.push("The arrival time at the destination marker is not recorded in the export.");
  }
  const points = r.points.map((p, i) => ({ lat: p.lat, lon: p.lon, name: p.name, time: times[i] ?? null, legSpeedKn: p.legSpeedKn }));
  const s = summarisePlanned(points, r.departure);
  return {
    file,
    name: r.name || file.replace(/\.gpx$/i, ""),
    start: r.start,
    end: r.end,
    points,
    distanceNm: s.distanceNm,
    departure: s.departure,
    arrival: s.arrival,
    durationH: s.durationH,
    avgSpeedKn: s.avgSpeedKn,
    maxLegSpeedKn: s.maxLegSpeedKn,
    savedRouteGuid: null,
    mtime,
    warnings,
  };
}

/** Boat files (<plugins/weather_routing/boats/*.xml>): root OpenCPNWeatherRoutingBoat, <Polar FileName="…"/>. */
export function parseBoatFile(xml: string): { valid: boolean; polars: string[] } {
  if (!/<OpenCPNWeatherRoutingBoat[\s>]/.test(xml)) return { valid: false, polars: [] };
  const polars: string[] = [];
  for (const m of xml.matchAll(/<Polar(\s[^>]*)\/?>/g)) {
    const f = attr(m[1]!, "FileName");
    if (f) polars.push(f);
  }
  return { valid: true, polars };
}

export interface WrConfiguration {
  positions: { name: string; lat: number; lon: number }[];
  configurations: { start: string; end: string; startDate: string; startTime: string; boat: string; values: Record<string, string> }[];
}

/**
 * WeatherRoutingConfiguration.xml as the plugin last saved it (it saves when
 * its dialog closes or OpenCPN exits, so it can lag behind the open dialog).
 */
export function parseWrConfiguration(xml: string): WrConfiguration | null {
  if (!/<OpenCPNWeatherRoutingConfiguration[\s>]/.test(xml)) return null;
  const out: WrConfiguration = { positions: [], configurations: [] };
  for (const m of xml.matchAll(/<Position(\s[^>]*)\/?>/g)) {
    const lat = Number(attr(m[1]!, "Latitude"));
    const lon = Number(attr(m[1]!, "Longitude"));
    const name = attr(m[1]!, "Name") ?? "";
    if (Number.isFinite(lat) && Number.isFinite(lon)) out.positions.push({ name, lat, lon });
  }
  for (const m of xml.matchAll(/<Configuration(\s[^>]*)\/?>/g)) {
    const values: Record<string, string> = {};
    for (const a of m[1]!.matchAll(/\s([A-Za-z]+)\s*=\s*"([^"]*)"/g)) values[a[1]!] = xmlDecode(a[2]!);
    out.configurations.push({
      start: values.Start ?? "",
      end: values.End ?? "",
      startDate: values.StartDate ?? "",
      startTime: values.StartTime ?? "",
      boat: values.Boat ?? "",
      values,
    });
  }
  return out;
}

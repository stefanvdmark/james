/**
 * Minimal GRIB edition 1 and 2 inventory reader: model run time, forecast
 * valid times, originating centre, regular lat/lon grid extent and the
 * parameters present. It reads section headers only and never decodes data
 * values; James uses it to check that the forecast loaded for OpenCPN's GRIB
 * and Weather Routing plugins covers the planned passage. The plugins
 * themselves still read and use the data.
 *
 * Only regular lat/lon grids (GRIB1 data representation 0, GRIB2 template
 * 3.0) report an extent, which is what XyGrib, Saildocs, Expedition and the
 * OpenCPN GRIB downloader produce. Anything else is reported as such.
 */
import { gunzipSync } from "node:zlib";
import type { BBox, GribFileSummary } from "@james/marine";

const CENTRES: Record<number, string> = {
  7: "NCEP (US)",
  8: "NWS Telecomms (US)",
  34: "JMA (Japan)",
  54: "CMC (Canada)",
  74: "UK Met Office",
  78: "DWD (Germany)",
  84: "Météo-France",
  85: "Météo-France",
  96: "HNMS (Greece)",
  98: "ECMWF",
  214: "AEMET (Spain)",
  233: "Met Éireann",
  254: "EUMETSAT",
};

const G1_PARAMS: Record<number, string> = {
  1: "Pressure",
  2: "Pressure (MSL)",
  7: "Geopotential height",
  11: "Temperature",
  33: "Wind U",
  34: "Wind V",
  49: "Current U",
  50: "Current V",
  52: "Relative humidity",
  61: "Precipitation",
  71: "Cloud cover",
  100: "Significant wave height",
  101: "Wave direction",
  103: "Wave period",
  104: "Swell direction",
  105: "Swell height",
  106: "Swell period",
  180: "Wind gust",
};

function g2Param(discipline: number, cat: number, num: number): string {
  const k = `${discipline}.${cat}.${num}`;
  const m: Record<string, string> = {
    "0.0.0": "Temperature",
    "0.1.1": "Relative humidity",
    "0.1.8": "Precipitation",
    "0.2.0": "Wind direction",
    "0.2.1": "Wind speed",
    "0.2.2": "Wind U",
    "0.2.3": "Wind V",
    "0.2.22": "Wind gust",
    "0.3.0": "Pressure",
    "0.3.1": "Pressure (MSL)",
    "0.3.5": "Geopotential height",
    "0.6.1": "Cloud cover",
    "0.7.6": "CAPE",
    "10.0.3": "Significant wave height",
    "10.0.4": "Wave direction",
    "10.0.5": "Wind wave height",
    "10.0.8": "Swell height",
    "10.0.7": "Swell direction",
    "10.0.9": "Swell period",
    "10.0.11": "Wave period",
    "10.1.2": "Current U",
    "10.1.3": "Current V",
  };
  return m[k] ?? `Parameter ${k}`;
}

/** Sign-and-magnitude integers used by both editions. */
const s24 = (b: Buffer, o: number) => {
  const v = ((b[o]! & 0x7f) << 16) | (b[o + 1]! << 8) | b[o + 2]!;
  return b[o]! & 0x80 ? -v : v;
};
const s32 = (b: Buffer, o: number) => {
  const v = (b[o]! & 0x7f) * 0x1000000 + (b[o + 1]! << 16) + (b[o + 2]! << 8) + b[o + 3]!;
  return b[o]! & 0x80 ? -v : v;
};
const u16 = (b: Buffer, o: number) => (b[o]! << 8) | b[o + 1]!;
const u24 = (b: Buffer, o: number) => (b[o]! << 16) | (b[o + 1]! << 8) | b[o + 2]!;
const u32 = (b: Buffer, o: number) => b.readUInt32BE(o);

/** Seconds per GRIB time-range unit (code table 4 / 4.4). */
function unitSec(u: number): number | null {
  switch (u) {
    case 0:
      return 60;
    case 1:
      return 3600;
    case 2:
      return 86400;
    case 10:
      return 3 * 3600;
    case 11:
      return 6 * 3600;
    case 12:
      return 12 * 3600;
    case 13:
    case 254:
      return 1;
    default:
      return null;
  }
}

interface Acc {
  edition: number | null;
  centre: string | null;
  refs: Set<number>;
  validFrom: number | null;
  validTo: number | null;
  bbox: BBox | null;
  params: Set<string>;
  messages: number;
  unsupportedGrid: boolean;
}

function addValid(a: Acc, t: number) {
  if (!Number.isFinite(t)) return;
  a.validFrom = a.validFrom === null ? t : Math.min(a.validFrom, t);
  a.validTo = a.validTo === null ? t : Math.max(a.validTo, t);
}
function addBox(a: Acc, la1: number, la2: number, lo1: number, lo2: number) {
  let lonMin = lo1;
  let lonMax = lo2;
  if (lonMax < lonMin) lonMax += 360; // grid crossing the prime/anti-meridian in 0..360 notation
  if (lonMin > 180) {
    lonMin -= 360;
    lonMax -= 360;
  }
  const box = { latMin: Math.min(la1, la2), latMax: Math.max(la1, la2), lonMin, lonMax };
  if (!a.bbox) a.bbox = box;
  else
    a.bbox = {
      // Coverage of the forecast is what every parameter shares; intersect.
      latMin: Math.max(a.bbox.latMin, box.latMin),
      latMax: Math.min(a.bbox.latMax, box.latMax),
      lonMin: Math.max(a.bbox.lonMin, box.lonMin),
      lonMax: Math.min(a.bbox.lonMax, box.lonMax),
    };
}

function grib1(b: Buffer, o: number, end: number, a: Acc) {
  const pds = o + 8;
  if (pds + 28 > end) throw new Error("truncated GRIB1 section 1");
  const pdsLen = u24(b, pds);
  const centre = b[pds + 4]!;
  const flag = b[pds + 7]!;
  const param = b[pds + 8]!;
  const yy = b[pds + 12]!;
  const century = b[pds + 24]!;
  const year = (century - 1) * 100 + yy;
  const ref = Date.UTC(year, b[pds + 13]! - 1, b[pds + 14]!, b[pds + 15]!, b[pds + 16]!);
  const unit = unitSec(b[pds + 17]!);
  const p1 = b[pds + 18]!;
  const p2 = b[pds + 19]!;
  const tri = b[pds + 20]!;
  a.centre ??= CENTRES[centre] ?? `Centre ${centre}`;
  a.refs.add(ref);
  a.params.add(G1_PARAMS[param] ?? `Parameter ${param}`);
  if (unit !== null) {
    const steps = tri === 10 ? p1 * 256 + p2 : tri >= 2 && tri <= 5 ? p2 : p1;
    addValid(a, ref + steps * unit * 1000);
  }
  if (flag & 0x80) {
    const gds = pds + pdsLen;
    if (gds + 28 > end) throw new Error("truncated GRIB1 grid section");
    if (b[gds + 5] === 0) {
      addBox(a, s24(b, gds + 10) / 1000, s24(b, gds + 17) / 1000, s24(b, gds + 13) / 1000, s24(b, gds + 20) / 1000);
    } else a.unsupportedGrid = true;
  } else a.unsupportedGrid = true;
}

function grib2(b: Buffer, o: number, end: number, discipline: number, a: Acc) {
  let p = o + 16;
  let ref: number | null = null;
  while (p + 5 <= end) {
    if (b.toString("latin1", p, p + 4) === "7777") return;
    const len = u32(b, p);
    const num = b[p + 4]!;
    if (len < 5 || p + len > end) throw new Error("bad GRIB2 section length");
    if (num === 1 && len >= 19) {
      const centre = u16(b, p + 5);
      a.centre ??= CENTRES[centre] ?? `Centre ${centre}`;
      ref = Date.UTC(u16(b, p + 12), b[p + 14]! - 1, b[p + 15]!, b[p + 16]!, b[p + 17]!, b[p + 18]!);
      a.refs.add(ref);
    } else if (num === 3 && len >= 14) {
      const tpl = u16(b, p + 12);
      if (tpl === 0 && len >= 72) {
        const basic = u32(b, p + 38);
        const sub = u32(b, p + 42);
        const scale = basic === 0 || basic === 0xffffffff || sub === 0 || sub === 0xffffffff ? 1e-6 : basic / sub;
        addBox(a, s32(b, p + 46) * scale, s32(b, p + 55) * scale, u32(b, p + 50) * scale, u32(b, p + 59) * scale);
      } else a.unsupportedGrid = true;
    } else if (num === 4 && len >= 22) {
      const tpl = u16(b, p + 7);
      a.params.add(g2Param(discipline, b[p + 9]!, b[p + 10]!));
      a.messages++;
      if (ref !== null) {
        if (tpl === 8 && len >= 41) {
          addValid(a, Date.UTC(u16(b, p + 34), b[p + 36]! - 1, b[p + 37]!, b[p + 38]!, b[p + 39]!, b[p + 40]!));
        } else if (tpl <= 15) {
          const unit = unitSec(b[p + 17]!);
          if (unit !== null) addValid(a, ref + s32(b, p + 18) * unit * 1000);
        }
      }
    }
    p += len;
  }
}

export function inspectGrib(name: string, size: number, mtime: number, raw: Buffer): GribFileSummary {
  const out: GribFileSummary = {
    name,
    size,
    mtime,
    status: "ok",
    detail: null,
    edition: null,
    centre: null,
    referenceTimes: [],
    validFrom: null,
    validTo: null,
    bbox: null,
    parameters: [],
    messages: 0,
  };
  let b = raw;
  if (b.length >= 3 && b[0] === 0x42 && b[1] === 0x5a && b[2] === 0x68) {
    return { ...out, status: "compressed", detail: "bzip2-compressed; OpenCPN can read it, James does not inspect it." };
  }
  if (b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b) {
    try {
      b = gunzipSync(b, { maxOutputLength: 96 * 1024 * 1024 });
    } catch (err) {
      return { ...out, status: "error", detail: `Could not decompress: ${(err as Error).message}` };
    }
  }
  const a: Acc = { edition: null, centre: null, refs: new Set(), validFrom: null, validTo: null, bbox: null, params: new Set(), messages: 0, unsupportedGrid: false };
  let o = b.indexOf("GRIB", 0, "latin1");
  let msgs = 0;
  try {
    while (o >= 0 && o + 16 <= b.length) {
      const edition = b[o + 7]!;
      let len: number;
      if (edition === 1) {
        len = u24(b, o + 4);
        if (len & 0x800000) throw new Error("GRIB1 large-message encoding is not supported");
      } else if (edition === 2) {
        const hi = u32(b, o + 8);
        if (hi !== 0) throw new Error("message too large");
        len = u32(b, o + 12);
      } else throw new Error(`unknown GRIB edition ${edition}`);
      const end = o + len;
      if (len < 16 || end > b.length) throw new Error("truncated message");
      a.edition ??= edition;
      if (edition === 1) {
        grib1(b, o, end, a);
        a.messages++;
      } else grib2(b, o, end, b[o + 6]!, a);
      msgs++;
      o = b.indexOf("GRIB", end, "latin1");
    }
  } catch (err) {
    if (msgs === 0) return { ...out, status: "error", detail: `Not a readable GRIB file: ${(err as Error).message}` };
    out.detail = `Read ${msgs} messages, then: ${(err as Error).message}`;
  }
  if (msgs === 0) return { ...out, status: "error", detail: "No GRIB messages found." };
  if (a.unsupportedGrid && !a.bbox) out.detail = (out.detail ? out.detail + " " : "") + "Grid type is not a regular lat/lon grid; coverage not shown.";
  if (a.bbox && (a.bbox.latMin > a.bbox.latMax || a.bbox.lonMin > a.bbox.lonMax)) a.bbox = null;
  return {
    ...out,
    edition: a.edition,
    centre: a.centre,
    referenceTimes: [...a.refs].sort((x, y) => x - y),
    validFrom: a.validFrom,
    validTo: a.validTo,
    bbox: a.bbox,
    parameters: [...a.params].sort(),
    messages: a.messages,
  };
}

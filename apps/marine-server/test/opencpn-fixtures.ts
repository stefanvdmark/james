/**
 * Synthetic fixtures for the OpenCPN integration tests: minimal but
 * spec-conformant GRIB1/GRIB2 headers (no data values) and a GPX file in the
 * exact shape the Weather Routing plugin 1.15.x exports.
 */

const sm = (v: number, bytes: number) => {
  // sign-and-magnitude big-endian
  const a = Math.abs(Math.round(v));
  const out = Buffer.alloc(bytes);
  out.writeUIntBE(a, 0, bytes);
  if (v < 0) out[0]! |= 0x80;
  return out;
};
const u = (v: number, bytes: number) => {
  const b = Buffer.alloc(bytes);
  b.writeUIntBE(v, 0, bytes);
  return b;
};

/** One GRIB2 message with a regular lat/lon grid and one field per (cat, num, hour). */
export function grib2Message(o: {
  ref: Date;
  la1: number;
  la2: number;
  lo1: number;
  lo2: number;
  fields: { discipline?: number; cat: number; num: number; hour: number }[];
  centre?: number;
}): Buffer {
  const sec1 = Buffer.concat([
    u(21, 4),
    u(1, 1),
    u(o.centre ?? 7, 2),
    u(0, 2),
    u(2, 1),
    u(1, 1),
    u(1, 1),
    u(o.ref.getUTCFullYear(), 2),
    u(o.ref.getUTCMonth() + 1, 1),
    u(o.ref.getUTCDate(), 1),
    u(o.ref.getUTCHours(), 1),
    u(o.ref.getUTCMinutes(), 1),
    u(0, 1),
    u(0, 1),
    u(1, 1),
  ]);
  // Section 3, template 3.0 (72 bytes)
  const body3 = Buffer.alloc(72);
  body3.writeUInt32BE(72, 0);
  body3[4] = 3;
  body3.writeUInt32BE(4, 6); // number of points
  body3.writeUInt16BE(0, 12); // template 3.0
  body3.writeUInt32BE(2, 30); // Ni
  body3.writeUInt32BE(2, 34); // Nj
  body3.writeUInt32BE(0, 38); // basic angle
  body3.writeUInt32BE(0xffffffff, 42);
  sm(o.la1 * 1e6, 4).copy(body3, 46);
  u(((o.lo1 % 360) + 360) % 360 * 1e6, 4).copy(body3, 50);
  sm(o.la2 * 1e6, 4).copy(body3, 55);
  u(((o.lo2 % 360) + 360) % 360 * 1e6, 4).copy(body3, 59);
  const parts: Buffer[] = [sec1, body3];
  for (const f of o.fields) {
    const s4 = Buffer.alloc(34);
    s4.writeUInt32BE(34, 0);
    s4[4] = 4;
    s4.writeUInt16BE(0, 7); // template 4.0
    s4[9] = f.cat;
    s4[10] = f.num;
    s4[17] = 1; // hours
    sm(f.hour, 4).copy(s4, 18);
    const s5 = Buffer.concat([u(21, 4), u(5, 1), Buffer.alloc(16)]);
    const s7 = Buffer.concat([u(5, 4), u(7, 1)]);
    parts.push(s4, s5, s7);
  }
  // GRIB2 repeats sections 4–7 per field; discipline is per message, so all fields share it here.
  const body = Buffer.concat([...parts, Buffer.from("7777", "latin1")]);
  const total = 16 + body.length;
  const s0 = Buffer.concat([Buffer.from("GRIB", "latin1"), u(0, 2), u(o.fields[0]?.discipline ?? 0, 1), u(2, 1), u(0, 4), u(total, 4)]);
  return Buffer.concat([s0, body]);
}

/** One GRIB1 message (PDS + lat/lon GDS) for a parameter at a forecast hour. */
export function grib1Message(o: { ref: Date; param: number; hour: number; la1: number; la2: number; lo1: number; lo2: number }): Buffer {
  const pds = Buffer.alloc(28);
  pds.writeUIntBE(28, 0, 3);
  pds[3] = 2;
  pds[4] = 7; // NCEP
  pds[7] = 0x80; // GDS present
  pds[8] = o.param;
  const year = o.ref.getUTCFullYear();
  pds[12] = year % 100 === 0 ? 100 : year % 100;
  pds[13] = o.ref.getUTCMonth() + 1;
  pds[14] = o.ref.getUTCDate();
  pds[15] = o.ref.getUTCHours();
  pds[16] = 0;
  pds[17] = 1; // hours
  pds[18] = o.hour;
  pds[20] = 0;
  pds[24] = Math.floor((year - 1) / 100) + 1;
  const gds = Buffer.alloc(32);
  gds.writeUIntBE(32, 0, 3);
  gds[5] = 0;
  gds.writeUInt16BE(2, 6);
  gds.writeUInt16BE(2, 8);
  sm(o.la1 * 1000, 3).copy(gds, 10);
  sm(o.lo1 * 1000, 3).copy(gds, 13);
  sm(o.la2 * 1000, 3).copy(gds, 17);
  sm(o.lo2 * 1000, 3).copy(gds, 20);
  const bds = Buffer.alloc(12);
  bds.writeUIntBE(12, 0, 3);
  const body = Buffer.concat([pds, gds, bds, Buffer.from("7777", "latin1")]);
  const total = 8 + body.length;
  return Buffer.concat([Buffer.from("GRIB", "latin1"), u(total, 3), u(1, 1), body]);
}

/** A Weather Routing 1.15.x "Export Route" GPX (local time zone +02:00 in the etd values). */
export const WR_GPX = `<?xml version="1.0" encoding="utf-8"?>
<gpx version="1.1" creator="OpenCPN" xmlns="http://www.topografix.com/GPX/1/1" xmlns:opencpn="http://www.opencpn.org">
  <rte>
    <name>WXRoute_06-01-26_10-00_IJmuiden_Lowestoft</name>
    <extensions>
      <opencpn:start>IJmuiden</opencpn:start>
      <opencpn:end>Lowestoft</opencpn:end>
      <opencpn:guid>7f0c2a10-aaaa-bbbb-cccc-000000000001</opencpn:guid>
      <opencpn:planned_departure>2026-06-01T08:00:00Z</opencpn:planned_departure>
    </extensions>
    <rtept lat="52.460000" lon="4.550000">
      <name>WX-Route-Point-0001-0</name>
      <sym>circle</sym>
    </rtept>
    <rtept lat="52.460000" lon="3.900000">
      <name>WX-Route-Point-0001-1</name>
      <sym>circle</sym>
      <extensions><opencpn:rte_properties planned_speed="6.500000" etd="2026-06-01T10:00:00"/></extensions>
    </rtept>
    <rtept lat="52.470000" lon="3.200000">
      <name>WX-Route-Point-0001-2</name>
      <sym>circle</sym>
      <extensions><opencpn:rte_properties planned_speed="7.000000" etd="2026-06-01T14:00:00"/></extensions>
    </rtept>
    <rtept lat="52.475000" lon="1.760000">
      <name>Weather Route Destination</name>
      <sym>circle</sym>
    </rtept>
  </rte>
</gpx>`;

export const WR_CONFIG = `<?xml version="1.0" encoding="utf-8" ?>
<OpenCPNWeatherRoutingConfiguration version="1.0" creator="Opencpn Weather Routing plugin">
    <Position Name="IJmuiden" Latitude="52.46000" Longitude="4.55000" />
    <Position Name="Lowestoft &amp; harbour" Latitude="52.47500" Longitude="1.76000" />
    <Configuration Start="IJmuiden" StartDate="2026-06-01" StartTime="08:00:00" End="Lowestoft" dt="3600" Boat="/home/pi/.opencpn/plugins/weather_routing/boats/Boat.xml" MaxTrueWindKnots="25" MaxSwellMeters="3" DetectLand="1" />
</OpenCPNWeatherRoutingConfiguration>`;

export const BOAT_XML = `<?xml version="1.0" encoding="utf-8" ?>
<OpenCPNWeatherRoutingBoat version="1.0" creator="Opencpn Weather Routing plugin">
    <Polar FileName="first27.pol" CrossOverRegion="" />
</OpenCPNWeatherRoutingBoat>`;

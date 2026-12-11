import { describe, expect, it } from "vitest";
import {
  degToRad,
  fixed,
  formatAge,
  formatDuration,
  formatLatitude,
  formatLongitude,
  formatValue,
  fromSourceUnit,
  knotsToMs,
  msToKnots,
  normalize180,
  normalize360,
  sideOf,
  toDisplay,
} from "../src/units.js";

describe("unit conversion", () => {
  it("converts m/s to knots exactly (1 kn = 1852 m/h)", () => {
    expect(msToKnots(1852 / 3600)).toBeCloseTo(1, 12);
    expect(msToKnots(5)).toBeCloseTo(9.7192, 4);
    expect(knotsToMs(msToKnots(3.2))).toBeCloseTo(3.2, 12);
  });

  it("normalises angles", () => {
    expect(normalize360(-10)).toBe(350);
    expect(normalize360(720)).toBe(0);
    expect(normalize180(190)).toBe(-170);
    expect(normalize180(-190)).toBe(170);
    expect(normalize180(180)).toBe(180);
  });

  it("distinguishes port and starboard (Signal K: negative = port)", () => {
    expect(sideOf(degToRad(-35))).toBe("port");
    expect(sideOf(degToRad(35))).toBe("starboard");
    expect(sideOf(0)).toBe("ahead");
    expect(sideOf(Math.PI)).toBe("astern");
  });

  it("converts each quantity once, from SI", () => {
    expect(toDisplay("temperature", 293.15)).toBeCloseTo(20, 10);
    expect(toDisplay("ratio", 0.64)).toBeCloseTo(64, 10);
    expect(toDisplay("depth", 12.3)).toBe(12.3);
    expect(toDisplay("bearing", degToRad(-90))).toBeCloseTo(270, 10);
  });
});

describe("formatting", () => {
  it("never shows missing values as zero", () => {
    expect(formatValue("speed", null)).toBeNull();
    expect(formatValue("speed", undefined)).toBeNull();
    expect(formatValue("speed", NaN)).toBeNull();
    expect(formatValue("speed", "5")).toBeNull();
    expect(formatValue("position", { latitude: 91, longitude: 0 })).toBeNull();
  });

  it("formats a real zero as zero", () => {
    expect(formatValue("speed", 0)?.text).toBe("0.0");
    expect(formatValue("depth", 0)?.text).toBe("0.0");
  });

  it("formats speed in knots with one decimal", () => {
    expect(formatValue("speed", knotsToMs(6.44))).toMatchObject({ text: "6.4", unit: "kn" });
  });

  it("formats bearings with three digits and wraps 359.6° to 000°", () => {
    expect(formatValue("bearing", degToRad(5), { reference: "true" })).toMatchObject({ text: "005", unit: "°", qualifier: "T" });
    expect(formatValue("bearing", degToRad(359.6))?.text).toBe("000");
    expect(formatValue("bearing", degToRad(359.4))?.text).toBe("359");
    expect(formatValue("bearing", degToRad(12), { reference: "magnetic" })?.qualifier).toBe("M");
  });

  it("formats relative angles with P/S and absolute value", () => {
    expect(formatValue("relativeAngle", degToRad(-32.4))).toMatchObject({ text: "32", qualifier: "P", side: "port" });
    expect(formatValue("relativeAngle", degToRad(147))).toMatchObject({ text: "147", qualifier: "S", side: "starboard" });
  });

  it("uses one decimal for shallow depth and none for deep water", () => {
    expect(formatValue("depth", 3.46)?.text).toBe("3.5");
    expect(formatValue("depth", 23.46)?.text).toBe("23");
  });

  it("formats temperature, ratio, voltage and duration", () => {
    expect(formatValue("temperature", 294.25)).toMatchObject({ text: "21.1", unit: "°C" });
    expect(formatValue("ratio", 0.873)).toMatchObject({ text: "87", unit: "%" });
    expect(formatValue("voltage", 12.678)).toMatchObject({ text: "12.68", unit: "V" });
    expect(formatValue("duration", 7500)?.text).toBe("2 h 05 min");
  });

  it("formats positions as degrees and decimal minutes", () => {
    expect(formatLatitude(52.10205)).toBe("52°06.123′N");
    expect(formatLongitude(-4.5)).toBe("004°30.000′W");
    expect(formatLatitude(-0.999999)).toBe("01°00.000′S");
  });

  it("never prints negative zero", () => {
    expect(fixed(-0.04, 1)).toBe("0.0");
    expect(formatValue("current", -0.01)?.text).toBe("0.0");
  });

  it("describes ages and durations", () => {
    expect(formatAge(0.5)).toBe("just now");
    expect(formatAge(42)).toBe("42 s ago");
    expect(formatAge(600)).toBe("10 min ago");
    expect(formatAge(null)).toBe("never");
    expect(formatDuration(45)).toBe("45 s");
  });
});

describe("Home Assistant source units", () => {
  it("converts from the entity's reported unit", () => {
    expect(fromSourceUnit("temperature", 20, "°C")).toBeCloseTo(293.15);
    expect(fromSourceUnit("temperature", 68, "°F")).toBeCloseTo(293.15);
    expect(fromSourceUnit("ratio", 55, "%")).toBeCloseTo(0.55);
    expect(fromSourceUnit("power", 1.2, "kW")).toBeCloseTo(1200);
    expect(fromSourceUnit("speed", 10, "kn")).toBeCloseTo(knotsToMs(10));
  });

  it("refuses to guess when the unit is missing or wrong", () => {
    expect(fromSourceUnit("temperature", 20, null)).toBeUndefined();
    expect(fromSourceUnit("temperature", 20, "%")).toBeUndefined();
    expect(fromSourceUnit("ratio", 55, "")).toBeUndefined();
    expect(fromSourceUnit("voltage", 12, "A")).toBeUndefined();
  });
});

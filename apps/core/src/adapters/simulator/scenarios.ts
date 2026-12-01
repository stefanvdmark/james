import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ScenarioActionIdSchema, ScenarioIdSchema, VesselProfileSchema, type ScenarioId, type VesselProfile } from "@james/shared";

export const ScenarioDefinitionSchema = z.object({
  id: ScenarioIdSchema,
  title: z.string().max(80),
  summary: z.string().max(300),
  setting: z.string().max(300),
  startHourLocal: z.number().min(0).max(23),
  baseline: z.object({
    shoreConnected: z.boolean(),
    soc: z.number().min(0).max(1),
    freshLevel: z.number().min(0).max(1),
    wasteLevel: z.number().min(0).max(1),
    fridgeC: z.number().min(-10).max(30),
    cabinC: z.number().min(-10).max(45),
    solarPeakW: z.number().min(0).max(2000),
    lightsW: z.number().min(0).max(500),
    windMs: z.number().min(0).max(40),
    depthM: z.number().min(0).max(200),
    anchor: z.object({ maxRadiusM: z.number().positive(), baseRadiusM: z.number().nonnegative() }).nullable(),
    waterUseLPerHour: z.number().min(0).max(100),
  }),
  guide: z.array(z.string().max(300)).max(6),
  suggestedQuestions: z.array(z.string().max(120)).max(5),
  actions: z.array(ScenarioActionIdSchema).max(6),
});
export type ScenarioDefinition = z.infer<typeof ScenarioDefinitionSchema>;

export const SCENARIO_ORDER: ScenarioId[] = ["shore-power-lost", "evening-at-anchor", "sensor-connection-lost"];

export interface DemoFixtures {
  profile: VesselProfile;
  scenarios: Map<ScenarioId, ScenarioDefinition>;
}

export function loadDemoFixtures(fixturesDir: string): DemoFixtures {
  const profile = VesselProfileSchema.parse(JSON.parse(fs.readFileSync(path.join(fixturesDir, "vessel", "profile.json"), "utf8")));
  if (!profile.fictional) throw new Error("The demo vessel profile must be marked fictional.");
  const scenarios = new Map<ScenarioId, ScenarioDefinition>();
  for (const id of SCENARIO_ORDER) {
    const raw = JSON.parse(fs.readFileSync(path.join(fixturesDir, "scenarios", `${id}.json`), "utf8"));
    const def = ScenarioDefinitionSchema.parse(raw);
    if (def.id !== id) throw new Error(`Scenario file ${id}.json declares id ${def.id}`);
    scenarios.set(id, def);
  }
  return { profile, scenarios };
}

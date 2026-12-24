import fs from "node:fs";
import path from "node:path";
import type { BoatTemplate } from "@james/marine/boat";
import { TemplateSchema } from "@james/marine/boat-schema";

/** Read templates from a folder. Anything invalid or not approved is left out and reported. */
export function loadTemplates(dir: string): { templates: BoatTemplate[]; problems: string[] } {
  const templates: BoatTemplate[] = [];
  const problems: string[] = [];
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return { templates, problems: [`Boat catalogue not found: ${dir}`] };
  }
  for (const f of files) {
    try {
      const t = TemplateSchema.safeParse(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
      if (!t.success) problems.push(`${f}: ${t.error.issues[0]?.path.join(".")} ${t.error.issues[0]?.message}`);
      else if (t.data.review.status !== "approved") problems.push(`${f}: not approved (${t.data.review.status}), left out`);
      else if (templates.some((x) => x.id === t.data.id && x.version === t.data.version)) problems.push(`${f}: duplicate of ${t.data.id} version ${t.data.version}, left out`);
      else templates.push(t.data);
    } catch (e) {
      problems.push(`${f}: ${(e as Error).message}`);
    }
  }
  return { templates, problems };
}

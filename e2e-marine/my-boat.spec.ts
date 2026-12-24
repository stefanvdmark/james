import { expect, test } from "@playwright/test";
import { bigTargets, FakeWiring, firstMap, James, nav, noOverflow, shot, tile, view } from "./james";

let james: James;
let wiring: FakeWiring | null = null;
const begin = async (o: { boatModel?: boolean; wiring?: boolean } = {}) => {
  if (o.wiring) wiring = new FakeWiring();
  james = new James({ boatModel: o.boatModel, signalk: wiring ? await wiring.start() : undefined });
  await james.start();
};
test.afterEach(async () => {
  await james.close();
  await wiring?.close();
  wiring = null;
});
const EQUIPMENT = ["solar_panels", "solar_controller", "house_battery", "inverter", "starlink", "cameras"];

test("1. a new owner makes a first map without plugin or internet, and finds it again after a restart", async ({ page, context }, info) => {
  await begin();
  // Nothing but the boat itself may be contacted.
  const outside: string[] = [];
  await context.route((u) => u.hostname !== "127.0.0.1", (r) => {
    outside.push(r.request().url());
    return r.abort();
  });
  await page.goto(james.url);
  await nav(page, "Map your boat").click();
  await expect(page.getByRole("heading", { name: "Which boat is yours?" })).toBeVisible();
  await page.getByLabel("Make and model").fill("bavaria 39 cruiser");
  await page.getByRole("list", { name: "Matching boats" }).getByRole("button").first().click();
  await expect(page.getByRole("heading", { name: "Does this look like your boat?" })).toBeVisible();
  await expect(page.getByText("Approximate layout.").first()).toBeVisible();
  await noOverflow(page);
  await bigTargets(page);
  await shot(page, "choose", info.project.name);
  await nav(page, "Yes, this is my boat").click();

  await expect(page.getByRole("heading", { name: "What do you have on board?" })).toBeVisible();
  for (const k of EQUIPMENT) await tile(page, k).getByRole("button").first().click();
  await nav(page, "One Solar panels more").click();
  await expect(tile(page, "solar_panels")).toContainText("2");
  await noOverflow(page);
  await bigTargets(page);
  await page.locator("main").evaluate((m) => m.scrollTo(0, 0));
  await shot(page, "equipment", info.project.name);

  // Leaving half way loses nothing.
  await page.reload();
  await expect(tile(page, "cameras").getByRole("button", { name: "One Cameras more" })).toBeVisible();
  await nav(page, "Show me the diagram").click();
  const inst = await james.map();
  const suggested = inst.connections.filter((c: { review: string }) => c.review === "suggested").length;
  await expect(page.getByTestId("draft-counts")).toContainText(`You added 6 devices. James suggests ${suggested} connections.`);
  await noOverflow(page);
  await bigTargets(page);
  await shot(page, "draft", info.project.name);

  await nav(page, "Save and answer one question").click();
  // Saving the draft must not turn guesses into facts.
  expect((await james.map()).connections.filter((c: { review: string }) => c.review === "confirmed")).toHaveLength(0);
  const q = page.getByRole("region", { name: "Question" });
  await shot(page, "question", info.project.name);
  await q.getByRole("button").first().click();
  await expect(page.getByRole("status").filter({ hasText: "Saved your answer" })).toBeVisible();
  await expect.poll(async () => (await james.map()).connections.filter((c: { review: string }) => c.review === "confirmed").length).toBeGreaterThan(0);
  await nav(page, "Finish for now").click();
  await expect(page.getByRole("heading", { level: 1, name: "Wind Rose" })).toBeVisible();

  // Place the inverter: tap its button, then tap the chart table on the plan.
  await view(page, "Plan").click();
  await expect(page.getByTestId("plan-top")).toBeVisible();
  const inv = inst.devices.find((d: { kind: string }) => d.kind === "inverter");
  const place = page.getByRole("button", { name: `Place ${inv.name}`, exact: true });
  if (await place.count()) await place.click();
  else {
    await page.getByRole("region", { name: "No place yet" }).getByRole("button", { name: new RegExp(`^${inv.name}`) }).click();
    await nav(page, "Point to it on the plan").click();
  }
  await expect(page.getByText(`Tap where ${inv.name} is`)).toBeVisible();
  const zone = page.locator('[data-zone="nav-table"]');
  await zone.scrollIntoViewIfNeeded();
  const box = (await zone.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(async () => (await james.map()).devices.find((d: { id: string }) => d.id === inv.id).position?.x ?? null).not.toBeNull();
  const placed = (await james.map()).devices.find((d: { id: string }) => d.id === inv.id);
  expect(placed.location.review).toBe("confirmed");
  expect(placed.position.z).toBeNull();
  await noOverflow(page);
  await page.getByTestId("plan-top").scrollIntoViewIfNeeded();
  await shot(page, "plan", info.project.name);

  await view(page, "3D").click();
  await expect(page.getByTestId("view-3d")).toHaveAttribute("data-ready", "true");
  await page.getByTestId("view-3d").scrollIntoViewIfNeeded();
  await shot(page, "3d", info.project.name);
  await page.getByTestId("view-3d").locator(`[data-marker="${inv.id}"]`).click();
  await expect(page.getByTestId("device-sheet")).toBeVisible();
  await expect(page.getByRole("dialog", { name: inv.name })).toBeVisible();
  await bigTargets(page);
  await shot(page, "device", info.project.name);

  await james.stop();
  await james.start();
  await page.goto(`${james.url}/systems/boat?view=plan`);
  await expect(page.getByRole("heading", { level: 1, name: "Wind Rose" })).toBeVisible();
  await expect(page.getByTestId("plan-top").locator(`[data-marker="${inv.id}"]`)).toBeVisible();
  expect(outside).toEqual([]);
});

test("steps from opening My Boat to the first diagram", async ({ page }) => {
  await begin();
  const t0 = Date.now();
  const taps = await firstMap(page, james.url, EQUIPMENT);
  console.log(`first diagram: 1 text field, ${taps} taps, ${Date.now() - t0} ms for the automated run`);
  expect(taps).toBeLessThanOrEqual(3 + EQUIPMENT.length);
});

test("2. imports recorded equipment twice without doubling it; a rejected suggestion stays rejected", async ({ page }) => {
  await begin({ wiring: true });
  await firstMap(page, james.url, ["starlink"]);
  // The tile and the imported record may be the same thing. James left it out and still asks.
  await nav(page, "Back").click();
  const found = page.getByRole("region", { name: "Found in Signal K Wiring" });
  await expect(found).toBeVisible();
  await found.getByRole("combobox").selectOption({ index: 1 });
  await nav(page, "Show me the diagram").click();
  await expect(page.getByTestId("draft-counts")).toBeVisible();
  await expect(page.getByTestId("draft-counts")).toContainText("came from Signal K Wiring");
  let inst = await james.map();
  const names = inst.devices.map((d: { name: string }) => d.name).sort();
  expect(names).toEqual(["House battery", "Inverter", "Starlink"]);
  expect(inst.cables).toHaveLength(2);
  await nav(page, "Finish for now").click();

  // A cable whose contents nobody recorded is not a reason to claim that it carries power.
  const star = inst.devices.find((d: { kind: string }) => d.kind === "starlink");
  expect(inst.cables.find((c: { to: string }) => c.to === star.id).conductors).toBeNull();
  expect(inst.connections.some((c: { kind: string; to: string }) => c.kind === "power" && c.to === star.id)).toBe(false);
  // Say no to: the battery feeds the inverter.
  const inverter = inst.devices.find((d: { kind: string }) => d.kind === "inverter");
  await page.getByTestId("diagram-simple").getByRole("button", { name: "Inverter" }).first().click();
  const link = page.getByTestId("device-sheet").locator('[data-link^="power:"]').first();
  await link.getByRole("button", { name: /Not true|Remove/ }).click();
  await expect(page.getByTestId("device-sheet").locator('[data-link^="power:"]')).toHaveCount(0);
  await page.keyboard.press("Escape");

  await nav(page, "Signal K Wiring").click();
  await nav(page, "Check for changes").click();
  await nav(page, "Update my map").click();
  await expect(page.getByText("Your map is up to date")).toBeVisible();
  inst = await james.map();
  expect(inst.devices).toHaveLength(3);
  expect(inst.cables).toHaveLength(2);
  expect(inst.connections.filter((c: { kind: string; to: string; review: string }) => c.kind === "power" && c.to === inverter.id && ["suggested", "confirmed"].includes(c.review))).toHaveLength(0);

  wiring!.installed = false;
  await nav(page, "Check for changes").click();
  await expect(page.getByText("My Boat works without it.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("diagram-simple").getByRole("button", { name: "House battery" }).first()).toBeVisible();
  expect(wiring!.writes).toBe(0);
});

test("3. Tell James, what depends on the inverter, correct it, undo it", async ({ page }, info) => {
  await begin();
  await firstMap(page, james.url, EQUIPMENT);
  await nav(page, "Finish for now").click();
  const tell = async (text: string) => {
    await nav(page, "Tell James").click();
    await page.getByLabel("What do you want to tell James?").fill(text);
    await nav(page, "Show me the change").click();
    await expect(page.getByRole("region", { name: "Proposed change" })).toBeVisible();
  };
  await tell("Starlink uses the inverter");
  // Showing a change is not making it.
  expect((await james.map()).connections.some((c: { review: string }) => c.review === "confirmed")).toBe(false);
  await nav(page, "Yes, change it").click();
  await expect(page.getByText("Saved on your map")).toBeVisible();
  await page.keyboard.press("Escape");
  await tell("The cameras use Starlink for internet but have their own power supply");
  await bigTargets(page);
  await shot(page, "tell", info.project.name);
  await nav(page, "Yes, change it").click();
  await expect(page.getByText("Saved on your map")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByTestId("diagram-simple").getByRole("button", { name: "Inverter" }).first().click();
  await nav(page, "What depends on this?").click();
  const panel = page.getByTestId("depends");
  await expect(panel).toContainText("Starlink");
  await expect(panel).toContainText(/remote|away|internet/i);
  await expect(panel.getByRole("heading", { name: "Has its own supply" })).toBeVisible();
  await expect(panel).not.toContainText(/cameras? (would )?(lose|stop|loses|lost)[^.]*power/i);
  await noOverflow(page);
  await shot(page, "depends", info.project.name);
  await panel.getByRole("button", { name: "Close" }).click();

  const before = await james.map();
  await tell("The inverter is under the chart table");
  await nav(page, "Yes, change it").click();
  await expect(page.getByText("Saved on your map")).toBeVisible();
  const inv = (i: { devices: { kind: string; location: unknown }[] }) => i.devices.find((d) => d.kind === "inverter")!;
  expect(inv(await james.map()).location).toMatchObject({ review: "confirmed" });
  await page.getByRole("dialog").getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => JSON.stringify(inv(await james.map()).location)).toBe(JSON.stringify(inv(before).location));
});

test("4a. unknown model, ambiguous model, and a second owner with the same boat", async ({ page }) => {
  await begin();
  await page.goto(`${james.url}/systems/boat`);
  await page.getByLabel("Make and model").fill("Zeewind 31");
  await expect(page.getByText("James has no drawing of this boat yet")).toBeVisible();
  await nav(page, "Remember that I want this drawing").click();
  await expect(nav(page, "Request saved on board")).toBeDisabled();
  // Several generations share this name, so James shows it and asks.
  await page.getByLabel("Make and model").fill("Bavaria 39");
  await page.getByRole("list", { name: "Matching boats" }).getByRole("button").first().click();
  await expect(page.getByRole("region", { name: "Boat preview" }).getByRole("status").or(page.getByRole("region", { name: "Boat preview" }).getByRole("alert")).first()).toBeVisible();
  await nav(page, "I’m not sure").click();
  await expect(page.getByRole("heading", { name: "What do you have on board?" })).toBeVisible();
  expect((await james.map()).template.certainty).toBe("unsure");
  await nav(page, "Back").click();
  await nav(page, "Use a general outline").click();
  await expect(page.getByRole("heading", { name: "What do you have on board?" })).toBeVisible();
  expect((await james.map()).template.id).toBe("generic-sailing-yacht");
  await tile(page, "starlink").getByRole("button").first().click();
  await expect(tile(page, "starlink").getByRole("button", { name: "One Starlink more" })).toBeVisible();

  // Another boat, same drawing: nothing of the first owner is in it.
  const first = james;
  james = new James();
  try {
    await james.start();
    await firstMap(page, james.url, ["inverter"]);
    const mine = await james.map();
    expect(mine.template.id).toBe("bavaria-39-cruiser-3c2h");
    expect(mine.devices.map((d: { kind: string }) => d.kind)).toEqual(["inverter"]);
    expect(JSON.stringify(mine)).not.toMatch(/starlink|lento/i);
  } finally {
    await first.close();
  }
});

test("4b. switched off: no trace of it", async ({ page }) => {
  await begin({ boatModel: false });
  await page.goto(james.url);
  await expect(page.locator("main")).toBeVisible();
  await expect(page.getByText("Map your boat")).toHaveCount(0);
  await page.goto(`${james.url}/systems`);
  await expect(page.getByText("My Boat")).toHaveCount(0);
  await page.goto(`${james.url}/systems/boat`);
  await expect(page.getByText("My Boat is not switched on")).toBeVisible();
  expect((await fetch(`${james.url}/api/v1/boat/owner`)).status).toBe(404);
});

test("4c. without WebGL the other views still do everything", async ({ page }, info) => {
  await begin();
  await page.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return type.startsWith("webgl") ? null : (real as (...a: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof real;
  });
  await firstMap(page, james.url, ["inverter"]);
  await nav(page, "Finish for now").click();
  await view(page, "3D").click();
  await expect(page.getByText("3D does not work in this browser")).toBeVisible();
  await view(page, "Plan").click();
  await expect(page.getByTestId("plan-top").getByTestId("interior")).toBeVisible();
  await nav(page, "Show the whole mast").click();
  await expect(nav(page, "Show the hull only")).toBeVisible();
  await noOverflow(page);
  await page.getByTestId("plan-side").scrollIntoViewIfNeeded();
  await shot(page, "mast", info.project.name);
});

test("4d. two people change the same map", async ({ page }) => {
  await begin();
  await firstMap(page, james.url, ["inverter", "starlink"]);
  await nav(page, "Finish for now").click();
  await page.getByTestId("diagram-simple").getByRole("button", { name: "Inverter" }).first().click();
  // Someone else renames Starlink on another screen, then this screen saves on the old version.
  const star = (await james.map()).devices.find((d: { kind: string }) => d.kind === "starlink");
  await james.ops([{ op: "updateDevice", id: star.id, name: "Dish on the arch" }]);
  await page.getByLabel("Room or area").selectOption("saloon");
  await expect(page.getByRole("status").filter({ hasText: /someone|another|changed/i })).toBeVisible();
  const again = nav(page, "Apply mine again");
  if (await again.isVisible()) await again.click();
  await expect.poll(async () => (await james.map()).devices.find((d: { kind: string }) => d.kind === "inverter").location?.zoneId).toBe("saloon");
  expect((await james.map()).devices.find((d: { id: string }) => d.id === star.id).name).toBe("Dish on the arch");
});

test("detailed diagram, example boat, and red night light", async ({ page }, info) => {
  await begin();
  await page.goto(`${james.url}/systems/boat?example=1`);
  await expect(page.getByRole("heading", { level: 1, name: "Lento y contento" })).toBeVisible();
  await expect(page.locator(".demo-stripes").first()).toBeVisible();
  await page.getByRole("radio", { name: "Detailed" }).click();
  await expect(page.getByTestId("diagram-detailed").locator(".react-flow__node").first()).toBeVisible();
  await bigTargets(page);
  await noOverflow(page);
  await shot(page, "detailed", info.project.name);
  // Red is for night watch: the 3D picture is rebuilt in it as well.
  await page.getByRole("button", { name: /^Theme: night/ }).click();
  await view(page, "3D").click();
  await expect(page.getByTestId("view-3d")).toHaveAttribute("data-ready", "true");
  await page.getByTestId("view-3d").scrollIntoViewIfNeeded();
  await shot(page, "example-red", info.project.name);
  // The example never reaches the owner's own map.
  const own = await james.map();
  expect(own.devices).toHaveLength(0);
  expect(own.vessel.name).toBe("Wind Rose");
});

import { expect, test } from "@playwright/test";

test.describe("landing page", () => {
  test("presents James, the live preview and both calls to action without overflow", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Meet James. More time sailing. A better understanding of your boat.");
    await expect(page.getByRole("link", { name: "Explore the demo" }).first()).toHaveAttribute("href", "/demo/");
    await expect(page.getByRole("link", { name: "Join the waiting list" })).toBeVisible();
    await expect(page.getByText("A Rumbline product")).toBeVisible();
    // The preview uses the real dashboard components, fed by the simulator baseline.
    await expect(page.locator(".s-preview .j-tile-label").filter({ hasText: "House battery" })).toBeVisible();
    // Five pillars, each with honest availability labels.
    for (const title of ["Navigation with OpenCPN", "Anchor watch you can understand", "Energy and water", "Connectivity and resilience", "An assistant that explains what it sees"]) {
      await expect(page.getByRole("heading", { level: 3, name: title })).toBeVisible();
    }
    await expect(page.locator("#pillar-energy-water")).toContainText("Exploring");
    await expect(page.locator("#pillar-navigation")).toContainText("In development");
    // Story teaser, roadmap preview (from content) and journal section.
    await expect(page.getByRole("link", { name: "Read the story" })).toHaveAttribute("href", "/our-story");
    await expect(page.getByText("Last reviewed 1 December 2026")).toBeVisible();
    await expect(page.getByRole("heading", { name: "From the journal" })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBe(0);
  });

  test("waiting list: validation, then success only after the server saves", async ({ page }) => {
    await page.goto("/#waitlist");
    // Consent v2 discloses the e-mail service in the form itself.
    await expect(page.getByText(/Emails about James are sent through Brevo/)).toBeVisible();
    const submit = page.getByRole("button", { name: "Join the waiting list" });
    await page.getByLabel("Email address", { exact: true }).fill("not-an-email");
    await submit.click();
    await expect(page.getByRole("alert")).toContainText("valid email");
    await page.getByLabel("Email address", { exact: true }).fill(`e2e-${Date.now()}@example.com`);
    await submit.click();
    await expect(page.getByRole("alert")).toContainText("tick the box");
    await page.getByLabel(/email me occasional updates/).check();
    await page.getByLabel(/early pilot/).check();
    await submit.click();
    await expect(page.getByRole("status")).toContainText("You're on the waiting list");
    await expect(page.getByRole("status")).toContainText("don't send an automatic confirmation email");
  });

  test("privacy notice is reachable and does not invent operator details", async ({ page }) => {
    await page.goto("/privacy/");
    await expect(page.getByRole("heading", { name: "Privacy notice" })).toBeVisible();
    await expect(page.getByText(/operator details to be published before launch/)).toBeVisible();
  });
});

test.describe("story, roadmap and journal", () => {
  test("are reachable from the navigation, server-rendered and fit the screen", async ({ page, isMobile }) => {
    await page.goto("/");
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Our story" }).click();
    await expect(page).toHaveURL(/\/our-story$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Why I started building James");
    await expect(page.getByText("By Stefan van der Mark")).toBeVisible();
    await expect(page.getByText(/slim sturen/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Explore the demo" }).last()).toHaveAttribute("href", "/demo/");

    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Roadmap" }).click();
    await expect(page).toHaveURL(/\/roadmap$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Where James is heading");
    await expect(page.getByText("Last reviewed: 1 December 2026")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Optional smart energy automation" })).toBeVisible();

    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Journal" }).click();
    await expect(page).toHaveURL(/\/blog$/);
    // No CMS configured in this run: an intentional empty state, not an error.
    await expect(page.getByRole("heading", { name: "The first articles are being written" })).toBeVisible();

    for (const url of ["/", "/our-story", "/roadmap", "/blog", "/privacy/"]) {
      await page.goto(url);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${url} overflow (${isMobile ? "mobile" : "desktop"})`).toBe(0);
    }
  });

  test("unknown articles return a real 404 page", async ({ page }) => {
    const res = await page.goto("/blog/this-article-does-not-exist");
    expect(res?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  });
});

test.describe("interactive demo", () => {
  test("scenario 1: shore power lost updates flows, events and the local summary", async ({ page, isMobile }) => {
    await page.goto("/demo/");
    await expect(page.getByText("Simulated demo")).toBeVisible();
    await expect(page.getByTitle("Live updates from James")).toBeVisible();
    await expect(page.getByText("All systems normal")).toBeVisible();
    await page.getByRole("button", { name: "Disconnect shore power" }).click();
    await expect(page.getByText("Shore power was lost — running on battery")).toBeVisible();
    await expect(page.locator(".j-tile").filter({ hasText: "Shore power" })).toContainText("Not connected");
    await page.getByRole("button", { name: "Events", exact: true }).click();
    const evt = page.locator(".j-event").filter({ hasText: "Shore power disconnected" });
    await expect(evt).toBeVisible();
    await evt.getByText(/Readings at the time/).click();
    await expect(evt.getByRole("columnheader", { name: "Before" })).toBeVisible();

    // Narrow layouts (phone and tablet) put the assistant behind a button.
    const ask = page.getByRole("button", { name: "Ask James" });
    if (isMobile || (await ask.isVisible())) await ask.click();
    await expect(page.getByText("Live AI chat is unavailable.")).toBeVisible();
    await page.getByRole("button", { name: "Local status summary" }).click();
    await expect(page.getByText(/Generated by James from current readings .* not by AI/)).toBeVisible();

    await page.getByRole("button", { name: "Reset scenario" }).click();
    await page.getByRole("button", { name: "Overview" }).click();
    await expect(page.getByText("All systems normal")).toBeVisible();
  });

  test("scenario 2: simulated anchor alarm", async ({ page }) => {
    await page.goto("/demo/");
    await page.getByRole("button", { name: "Evening at anchor" }).click();
    await expect(page.getByText(/of 40 m/)).toBeVisible();
    await page.getByRole("button", { name: "Simulate anchor drag" }).click();
    await page.getByRole("button", { name: "Skip ahead 1 min" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Simulated anchor alarm is active" })).toBeVisible();
    await page.getByRole("button", { name: "Energy", exact: true }).click();
    await expect(page.getByText(/Time until 20% reserve/)).toBeVisible();
  });

  test("scenario 3: a quiet sensor turns stale (never green) and recovers", async ({ page }) => {
    await page.goto("/demo/");
    await page.getByRole("button", { name: "Sensor connection lost" }).click();
    await page.getByRole("button", { name: "Disconnect fridge sensor" }).click();
    await page.getByRole("button", { name: "Skip ahead 1 min" }).click();
    await page.getByRole("button", { name: "System health" }).click();
    const fridgeRow = page.locator(".j-health-row").filter({ hasText: "Fridge temperature" });
    await expect(fridgeRow).toContainText("Not updating");
    await expect(page.locator(".j-health-row").filter({ hasText: "Demo simulator" })).toContainText("Connected");
    await page.getByRole("button", { name: "Restore fridge sensor" }).click();
    await expect(fridgeRow).toContainText("Up to date");
  });

  test("two browser contexts have isolated demo sessions", async ({ browser }) => {
    const a = await (await browser.newContext()).newPage();
    const b = await (await browser.newContext()).newPage();
    await a.goto("/demo/");
    await b.goto("/demo/");
    await a.getByRole("button", { name: "Disconnect shore power" }).click();
    await expect(a.getByText("Shore power was lost — running on battery")).toBeVisible();
    await b.waitForTimeout(1500);
    await expect(b.getByText("All systems normal")).toBeVisible();
  });
});

import { resolveAppUrl, type AppDefinition } from "@james/marine";
import { navigate } from "./router";

/** Open an application: desktop apps go through the James remote desktop, URLs open in a new tab. */
export function openApp(app: AppDefinition): void {
  if (app.launch.type === "desktop") return navigate("/apps/desktop");
  window.open(resolveAppUrl(app.launch.url, location), "_blank", "noopener");
}

export function appUrl(app: AppDefinition): string | null {
  return app.launch.type === "url" ? resolveAppUrl(app.launch.url, location) : null;
}

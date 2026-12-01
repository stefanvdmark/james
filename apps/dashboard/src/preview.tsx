import type { StateSnapshot } from "@james/shared";
import { KeyTiles, StatusHero } from "./components/Overview";
import { PowerFlow } from "./components/Energy";

/**
 * The real dashboard components, rendered read-only for the landing page preview.
 * Fed with a baseline snapshot from the demo simulator (/api/v1/demo/preview).
 */
export function ProductPreview({ snapshot }: { snapshot: StateSnapshot }) {
  return (
    <div className="j-embed j-app" style={{ minHeight: 0, background: "transparent" }}>
      <div style={{ display: "grid", gap: 12 }}>
        <StatusHero snapshot={snapshot} />
        <KeyTiles snapshot={snapshot} />
        <PowerFlow snapshot={snapshot} />
      </div>
    </div>
  );
}

import { useEffect, useState } from "react";
import { Sailboat } from "lucide-react";
import type { Installation } from "@james/marine/boat";
import { boatApi } from "../lib/boatApi";
import { navigate, useQuery } from "../lib/router";
import { useBootstrap } from "../lib/bootstrap";
import { usePrefs } from "../lib/prefs";
import { Button, Card } from "./common";

/**
 * Way in to My Boat. On Overview (firstUse) it disappears once the owner is done
 * with it or says "Not now"; under Systems it is always there.
 */
export function MyBoatCard({ firstUse }: { firstUse?: boolean }) {
  const boot = useBootstrap();
  const prefs = usePrefs();
  const kiosk = useQuery().get("kiosk") === "1";
  const ds = prefs.demo && boot.demo.enabled ? "demo" : "owner";
  const [inst, setInst] = useState<Installation | null>(null);
  useEffect(() => {
    let alive = true;
    boatApi.get(ds).then((s) => alive && setInst(s.installation), () => {});
    return () => void (alive = false);
  }, [ds]);
  if (firstUse && (kiosk || !inst || inst.wizard.dismissed || inst.wizard.finishedAt)) return null;
  const n = inst?.devices.filter((d) => !d.technical).length ?? 0;
  const started = Boolean(inst?.wizard.startedAt);
  const dismiss = async () => {
    if (!inst) return;
    setInst({ ...inst, wizard: { ...inst.wizard, dismissed: true } });
    await boatApi.ops(ds, inst.revision, [{ op: "setWizard", dismissed: true }]).catch(() => {});
  };
  return (
    <Card title={firstUse ? "Map your boat" : "My Boat"} icon={<Sailboat size={16} />} className="my-boat-card">
      <p className="text-sm">
        {inst?.wizard.finishedAt ? `${n} ${n === 1 ? "item" : "items"} on the map. See what is on board, where it is and what depends on what.` : started ? "You started a map of your boat. Carry on where you left off." : "Tap what you have on board and James draws a first map. It takes about two minutes and works without internet."}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => navigate("/systems/boat")}>
          {inst?.wizard.finishedAt ? "Open My Boat" : started ? "Continue" : "Map your boat"}
        </Button>
        {firstUse && (
          <Button variant="ghost" onClick={() => void dismiss()}>
            Not now
          </Button>
        )}
      </div>
    </Card>
  );
}

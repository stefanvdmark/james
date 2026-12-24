import { useEffect } from "react";
import { Undo2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button, IconButton } from "../../components/common";
import type { Boat } from "./useBoat";

/** Result of the last change, with Undo. Good news leaves by itself (undo stays under Changes); problems stay. `inline` is for panels, which cover the floating bar. */
export function NoticeBar({ boat, inline }: { boat: Boat; inline?: boolean }) {
  const n = boat.notice;
  const { setNotice } = boat;
  useEffect(() => {
    if (n?.tone !== "ok") return;
    const t = window.setTimeout(() => setNotice(null), 10_000);
    return () => clearTimeout(t);
  }, [n, setNotice]);
  if (!n) return null;
  return (
    <div role="status" data-tone={n.tone} className={cn("flex flex-wrap items-center gap-2 rounded-xl border bg-popover p-2 pl-3 text-sm text-popover-foreground", n.tone === "warn" && "border-warn", inline ? "sticky top-0 z-10 mb-4" : "fixed inset-x-3 bottom-20 z-40 mx-auto max-w-xl shadow-lg md:bottom-5")}>
      <span className="min-w-32 flex-1">{n.text}</span>
      {n.undo && <Button onClick={() => void boat.undo()}><Undo2 size={16} /> Undo</Button>}
      {n.retry && <Button onClick={() => { boat.setNotice(null); n.retry!(); }}>Apply mine again</Button>}
      <IconButton label="Close message" onClick={() => setNotice(null)}><X size={18} /></IconButton>
    </div>
  );
}

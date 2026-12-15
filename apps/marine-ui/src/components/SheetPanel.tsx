/** Radix-based panel behind `Sheet` in common.tsx; loaded on first open. */
import { cn } from "@/lib/utils";
import { Sheet as UISheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { SheetProps } from "./common";

export default function SheetPanel({ open, onClose, title, description, children, side = "right" }: SheetProps) {
  return (
    <UISheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side={side} className={cn("gap-0 bg-card", side === "right" ? "w-full sm:max-w-md" : "max-h-[85vh] rounded-t-2xl")}>
        <SheetHeader className="min-h-[4.75rem] justify-center border-b py-4 pr-18 pl-5">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription className={description ? undefined : "sr-only"}>{description ?? title}</SheetDescription>
        </SheetHeader>
        <div className="scroll-thin safe-b flex-1 overflow-y-auto p-5">{children}</div>
      </SheetContent>
    </UISheet>
  );
}

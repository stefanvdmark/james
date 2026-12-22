import { useState } from "react";
import { MessageCircleQuestion } from "lucide-react";
import { nextQuestion, type Op, type Question } from "@james/marine/boat";
import { cn } from "@/lib/utils";
import { Button } from "../../components/common";
import type { Boat } from "./useBoat";

type Preview = Question["options"][number]["preview"];

/** One question, with what each answer would draw. */
export function QuestionCard({ boat, onPreview, onAnswered, className }: { boat: Boat; onPreview?: (p: Preview, subjects: string[]) => void; onAnswered?: () => void; className?: string }) {
  const { question: q, remaining, skipped } = nextQuestion(boat.inst);
  const [picking, setPicking] = useState<{ id: string; on: Set<string> } | null>(null);
  if (!q) {
    return (
      <section className={cn("rounded-xl border bg-card p-4", className)} aria-label="Question">
        <p className="font-medium">No open questions right now.</p>
        {skipped > 0 && <Button className="mt-2" onClick={() => void boat.send([{ op: "clearDeferred" }])}>Show the {skipped} skipped {skipped === 1 ? "question" : "questions"}</Button>}
      </section>
    );
  }
  const show = (p: Preview) => onPreview?.(p, q.subjects);
  const answer = async (ops: Op[], say: string) => {
    show([]);
    if (await boat.send(ops, { say })) {
      setPicking(null);
      onAnswered?.();
    }
  };
  const pick = picking?.id === q.id ? picking : null;
  return (
    <section className={cn("rounded-xl border-2 border-primary/50 bg-card p-4", className)} aria-label="Question" data-question={q.id}>
      <p className="flex items-center gap-2 text-xs font-semibold text-muted-foreground"><MessageCircleQuestion size={16} aria-hidden /> One question{remaining > 1 ? ` (${remaining - 1} more if you like)` : ""}</p>
      <h2 className="mt-1 text-lg font-semibold">{q.text}</h2>
      {q.why && <p className="mt-1 text-sm text-muted-foreground">{q.why}</p>}
      {pick && q.checklist ? (
        <div className="mt-3 grid gap-1">
          {q.checklist.map((c) => (
            <label key={c.connectionId} className="flex min-h-11 items-center gap-3">
              <input type="checkbox" className="size-6 accent-[var(--primary)]" checked={pick.on.has(c.connectionId)} onChange={(e) => {
                const on = new Set(pick.on);
                if (e.target.checked) on.add(c.connectionId);
                else on.delete(c.connectionId);
                setPicking({ id: q.id, on });
              }} />
              {c.label}
            </label>
          ))}
          <div className="mt-2 flex gap-2">
            <Button variant="primary" onClick={() => void answer(q.checklist!.map((c): Op => ({ op: "review", id: c.connectionId, review: pick.on.has(c.connectionId) ? "confirmed" : "rejected" })), "Saved your answer.")}>Save</Button>
            <Button variant="ghost" onClick={() => setPicking(null)}>Back</Button>
          </div>
        </div>
      ) : (
        <div className="mt-3 grid gap-2 sm:flex sm:flex-wrap">
          {q.options.map((o) => (
            <Button key={o.id} className="h-auto min-h-12 whitespace-normal py-2" onPointerEnter={() => show(o.preview)} onPointerLeave={() => show([])} onFocus={() => show(o.preview)} onBlur={() => show([])} onClick={() => void answer(o.ops, "Saved your answer.")}>{o.label}</Button>
          ))}
          {q.checklist && <Button className="min-h-12" onClick={() => setPicking({ id: q.id, on: new Set(q.checklist!.map((c) => c.connectionId)) })}>Not all of them</Button>}
          <Button variant="ghost" className="min-h-12" onClick={() => void answer([{ op: "deferQuestion", id: q.id, signature: q.signature }], "Skipped. James will not ask again for now.")}>Not sure</Button>
        </div>
      )}
    </section>
  );
}

/** Narrow-screen chart/instrument split picker (shadcn Select); loaded only on phones. */
import type { SplitPreset } from "@james/marine";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export default function SplitSelect({ value, options, onChange }: { value: SplitPreset; options: { value: SplitPreset; label: string }[]; onChange: (v: SplitPreset) => void }) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as SplitPreset)}>
      <SelectTrigger size="sm" aria-label="Chart / instrument split" className="bg-muted/40 text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

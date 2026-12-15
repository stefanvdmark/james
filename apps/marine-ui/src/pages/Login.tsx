import { useState, type FormEvent } from "react";
import { Mark } from "../components/Shell";
import { Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "../components/common";
import { api } from "../lib/api";

export function LoginPage({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(pw);
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setPw("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-h-full items-center justify-center bg-[radial-gradient(ellipse_at_top,var(--color-muted),transparent_60%)] p-4">
      <Card className="w-full max-w-sm gap-6 rounded-3xl py-7 shadow-2xl">
        <CardHeader className="px-7">
          <div className="flex items-center gap-3">
            <Mark size={40} />
            <div>
              <CardTitle className="text-xl">James</CardTitle>
              <CardDescription className="text-xs">by Rumbline · onboard</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="px-7">
          <form onSubmit={submit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="pw">Password</Label>
              <Input
                id="pw"
                type="password"
                autoComplete="current-password"
                autoFocus
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "pw-error" : undefined}
                className="h-12 text-base"
              />
            </div>
            {error && (
              <p id="pw-error" role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button type="submit" variant="primary" size="lg" className="w-full" disabled={!pw || busy}>
              {busy && <Loader2 className="animate-spin" />}
              Sign in
            </Button>
          </form>
        </CardContent>
        <CardFooter className="px-7">
          <p className="text-xs text-faint">Works on the boat network without internet.</p>
        </CardFooter>
      </Card>
    </div>
  );
}

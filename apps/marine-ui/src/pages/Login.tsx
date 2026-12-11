import { useState, type FormEvent } from "react";
import { Mark } from "../components/Shell";
import { Button } from "../components/ui";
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
    <div className="flex min-h-full items-center justify-center p-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-3xl border border-line bg-surface p-7 shadow-2xl">
        <div className="mb-6 flex items-center gap-3">
          <Mark size={40} />
          <div>
            <h1 className="text-xl font-semibold">James</h1>
            <p className="text-xs text-muted">by Rumbline · onboard</p>
          </div>
        </div>
        <label className="mb-1 block text-sm font-medium" htmlFor="pw">
          Password
        </label>
        <input
          id="pw"
          type="password"
          autoComplete="current-password"
          autoFocus
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          className="mb-3 h-12 w-full rounded-xl border border-line-strong bg-surface-2 px-3 text-base outline-none focus:border-accent"
        />
        {error && <p className="mb-3 text-sm text-crit">{error}</p>}
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={!pw || busy}>
          Sign in
        </Button>
        <p className="mt-4 text-xs text-faint">Works on the boat network without internet.</p>
      </form>
    </div>
  );
}

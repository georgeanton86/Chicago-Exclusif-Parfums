import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getAccess, unlockWithCode } from "@/lib/access";

// Shown once per visit on the homepage. Returning visitors who already unlocked the private pathway skip it.
const seenKey = "cep-entry-gate-v1";

export default function EntryGate() {
  const [open, setOpen] = useState(false);
  const [askCode, setAskCode] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [, setLocation] = useLocation();

  useEffect(() => {
    let seen = false;
    try { seen = sessionStorage.getItem(seenKey) === "1" || Boolean(getAccess()); } catch { /* storage may be blocked */ }
    if (seen) return;
    const timer = window.setTimeout(() => setOpen(true), 700);
    return () => window.clearTimeout(timer);
  }, []);

  const finish = () => { try { sessionStorage.setItem(seenKey, "1"); } catch { /* ignore */ } setOpen(false); };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!code.trim()) return;
    setBusy(true); setError("");
    try { await unlockWithCode(code); finish(); setLocation("/private"); }
    catch (err) { setError(err instanceof Error ? err.message : "That code isn’t valid."); }
    finally { setBusy(false); }
  };

  return <Dialog open={open} onOpenChange={next => { if (!next) finish(); }}>
    <DialogContent className="max-w-md border-border bg-background text-center">
      <DialogHeader className="items-center text-center sm:text-center">
        <p className="eyebrow text-primary">G. Anton Parfums Chicago</p>
        <DialogTitle className="mt-3 font-serif text-4xl font-normal leading-tight">Welcome.</DialogTitle>
        <DialogDescription className="mt-3 text-sm leading-7 text-muted-foreground">Have an access code? Enter it for the private pathway. Otherwise, continue to the house.</DialogDescription>
      </DialogHeader>
      {!askCode ? <div className="flex flex-col gap-3">
        <button type="button" className="house-button" onClick={finish}>Continue — I don’t have a code</button>
        <button type="button" className="house-link self-center" onClick={() => setAskCode(true)}>I have a code</button>
      </div> : <form onSubmit={submit} className="space-y-4">
        <label htmlFor="access-code" className="eyebrow block">Your access code</label>
        <input id="access-code" autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false} value={code} onChange={e => { setCode(e.target.value); setError(""); }}
          className="w-full border border-border bg-transparent p-3 text-center font-serif text-3xl tracking-[.12em]" />
        {error && <p role="alert" className="text-sm text-[#edaaa0]">{error}</p>}
        <button type="submit" className="house-button w-full" disabled={busy || !code.trim()}>{busy ? "Checking…" : "Enter"}</button>
        <button type="button" className="house-link" onClick={() => { setAskCode(false); setError(""); }}>Back</button>
      </form>}
    </DialogContent>
  </Dialog>;
}

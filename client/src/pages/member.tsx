import { useCallback, useEffect, useState } from "react";
import { useRoute } from "wouter";
import Header from "@/components/header";
import Footer from "@/components/footer";
import { choiceLabel, dollars, lineupFor, pickTitle, type Choice, type Pick } from "@shared/membership";

type View = {
  name: string; email: string; status: string;
  plan: { id: string; name: string; picks: Pick[]; sprayMl: number; tinGrams: number; monthlyCents: number };
  cycle: null | { period: string; paidAt: string; chooseBy: string; choice: Choice | null; chosenAt: string | null; canChoose: boolean; housePick: boolean };
};

const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });

async function call(path: string, method: "GET" | "POST", body?: unknown) {
  const response = await fetch(path, { method, cache: "no-store", headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || "Something went wrong. Please try again.");
  return data;
}

function Shell({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    const meta = document.createElement("meta"); meta.name = "robots"; meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => { document.head.removeChild(meta); };
  }, []);
  return <div className="min-h-[100dvh]"><Header bar={false} /><main className="house-wrap mx-auto max-w-3xl pb-24 pt-36">{children}</main><Footer /></div>;
}

export default function Member() {
  const [, params] = useRoute("/member/:token");
  const token = params?.token ?? "";
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [picks, setPicks] = useState<Choice>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setView(await call(`/api/member/${token}`, "GET")); setError(""); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not load your membership."); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    setBusy(true); setError("");
    try { setView(await call(`/api/member/${token}/choice`, "POST", { choice: picks })); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not save your choice."); }
    finally { setBusy(false); }
  };
  const manage = async () => {
    setBusy(true); setError("");
    try { const { url } = await call(`/api/member/${token}/portal`, "POST"); window.location.href = url; }
    catch (err) { setError(err instanceof Error ? err.message : "Could not open billing."); setBusy(false); }
  };

  if (!view) return <Shell><h1 className="font-serif text-5xl">Your membership</h1>{error ? <p role="alert" className="mt-8 text-[#edaaa0]">{error}</p> : <p className="mt-8 text-muted-foreground">Loading…</p>}</Shell>;

  const cycle = view.cycle;
  const ready = view.plan.picks.every(pick => picks[pick]);
  return <Shell>
    <p className="eyebrow text-primary">G. Anton Parfums Chicago / Member</p>
    <h1 className="mt-4 font-serif text-5xl sm:text-6xl">{view.name}</h1>
    <p className="mt-4 text-sm text-muted-foreground">{view.plan.name} · {dollars(view.plan.monthlyCents)} per month · {view.status === "active" ? "Active" : view.status === "past_due" ? "Payment needs attention" : "Canceled"}</p>

    <section className="mt-12 border border-border p-7">
      <h2 className="eyebrow text-primary">This month</h2>
      {!cycle && <p className="mt-4 text-sm text-muted-foreground">We are still recording your first payment. Refresh this page in a minute.</p>}
      {cycle?.choice && <><p className="mt-4 font-serif text-3xl">{choiceLabel(cycle.choice)}</p><p className="mt-2 text-sm text-muted-foreground">Your choice is saved{cycle.chosenAt ? ` (${when(cycle.chosenAt)})` : ""}. We will ship it to you.</p></>}
      {cycle && !cycle.choice && cycle.housePick && <p className="mt-4 text-sm leading-7">The choosing window for this month has closed, so we are choosing for you. You will receive a house pick.</p>}
      {cycle?.canChoose && <>
        <p className="mt-4 text-sm leading-7 text-muted-foreground">Choose by <strong className="text-foreground">{when(cycle.chooseBy)}</strong>. If you don’t, we choose for you. Your choice is final once saved.</p>
        {view.plan.picks.map(pick => <fieldset key={pick} className="mt-6"><legend className="eyebrow">{pickTitle(pick, view.plan)}</legend>
          <div className="mt-3 flex flex-wrap gap-2">{lineupFor(pick).map(option => <button key={option.slug} type="button" className="size-choice" aria-pressed={picks[pick] === option.slug} onClick={() => setPicks(prev => ({ ...prev, [pick]: option.slug }))}>{option.name}</button>)}</div></fieldset>)}
        <button type="button" className="house-button mt-8" disabled={!ready || busy} onClick={save}>{busy ? "Saving…" : "Save my choice"}</button>
      </>}
    </section>

    {error && <p role="alert" className="mt-6 text-sm text-[#edaaa0]">{error}</p>}
    <section className="mt-8 border border-border p-7">
      <h2 className="eyebrow text-primary">Billing</h2>
      <p className="mt-4 text-sm leading-7 text-muted-foreground">Update your card, see receipts, or cancel. Canceling stops the next charge.</p>
      <button type="button" className="house-button mt-5" onClick={manage} disabled={busy}>Manage billing or cancel</button>
    </section>
    <p className="mt-8 text-xs leading-6 text-muted-foreground">Keep this page’s link private. Anyone with it can choose your scent for the month.</p>
  </Shell>;
}

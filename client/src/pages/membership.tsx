import { useEffect, useState } from "react";
import Header from "@/components/header";
import Footer from "@/components/footer";
import { dollars, memberPlans, monthlyTotalCents, renewalTerms, type MemberPlan } from "@shared/membership";

type Availability = { id: string; seats: number; seatsLeft: number }[];

async function post(path: string, body: unknown) {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || "Something went wrong. Please try again.");
  return data;
}

function PlanCard({ plan, left, open }: { plan: MemberPlan; left: number | null; open: boolean }) {
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const full = left !== null && left <= 0;
  const closed = !open;
  const start = async () => {
    setBusy(true); setError("");
    try {
      const { url } = await post("/api/membership/checkout", { plan: plan.id, acknowledged: agreed });
      window.location.href = url;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start checkout.");
      setBusy(false);
    }
  };
  return <article id={plan.id} className="flex flex-col border border-border bg-background p-7 md:p-9">
    <div className="flex items-baseline justify-between gap-3">
      <p className="eyebrow text-primary">Founding member</p>
      <p className={`eyebrow !text-[10px] ${full ? "text-[#edaaa0]" : left !== null && left <= 3 ? "text-primary" : ""}`}>{left === null ? " " : full ? "Full" : `${left} of ${plan.seats} seats left`}</p>
    </div>
    <h2 className="mt-4 font-serif text-5xl">{plan.name}</h2>
    <p className="mt-5 font-serif text-6xl text-primary">{dollars(plan.priceCents)}<span className="ml-2 text-lg text-muted-foreground">/ month</span></p>
    <p className="mt-2 text-xs text-muted-foreground">Regular price {dollars(plan.regularCents)} after founding seats close. {plan.shippingCents === 0 ? "Free shipping." : `+ ${dollars(plan.shippingCents)} shipping each month.`}</p>
    <ul className="mt-6 space-y-2 text-sm">
      <li><strong>2 × {plan.sprayMl} mL</strong> sprays</li>
      <li><strong>{plan.tinGrams} g</strong> hard cologne</li>
      <li className="text-muted-foreground">You choose your scents each month</li>
      <li className="text-muted-foreground">If you don’t choose, we choose for you</li>
      <li className="text-muted-foreground">Your founding price is locked while you stay</li>
    </ul>
    <label className="mt-6 flex items-start gap-3 text-xs leading-6"><input type="checkbox" className="mt-1 h-4 w-4" checked={agreed} onChange={e => setAgreed(e.target.checked)} disabled={full || closed} />
      <span>{renewalTerms(plan)}</span></label>
    {error && <p role="alert" className="mt-4 text-sm text-[#edaaa0]">{error}</p>}
    <button type="button" className="house-button mt-6 w-full" disabled={!agreed || busy || full || closed} onClick={start}>
      {closed ? "Opening soon" : full ? "Full" : busy ? "Opening secure checkout…" : `Join for ${dollars(monthlyTotalCents(plan))} / month`}
    </button>
  </article>;
}

export default function Membership() {
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    fetch("/api/membership/plans", { cache: "no-store" }).then(r => r.ok ? r.json() : null).then(d => { setAvailability(d?.plans ?? null); setOpen(Boolean(d?.open)); }).catch(() => setAvailability(null));
  }, []);
  const totalLeft = availability ? availability.reduce((sum, row) => sum + row.seatsLeft, 0) : null;
  const totalSeats = memberPlans.reduce((sum, plan) => sum + plan.seats, 0);
  return <div className="min-h-[100dvh]"><Header /><main>
    <section className="border-b border-border bg-warm-gray"><div className="house-wrap pb-14 pt-40 text-center md:pb-20 md:pt-48">
      <p className="eyebrow text-primary">G. Anton Parfums Chicago / Founding membership</p>
      <h1 className="mx-auto mt-8 max-w-4xl font-serif text-6xl leading-[.95] sm:text-8xl">Founding <i className="text-primary">members.</i></h1>
      <p className="mx-auto mt-8 max-w-xl text-sm leading-8 text-muted-foreground">Two sprays and a hard cologne every month, chosen by you. Founding prices are locked for as long as you stay, and only {totalSeats} founding seats exist.</p>
      {totalLeft !== null && <p className="eyebrow mt-8 text-primary">{totalLeft} of {totalSeats} founding seats left</p>}
    </div></section>
    <section className="house-wrap grid gap-5 py-14 md:grid-cols-2 md:py-20 xl:grid-cols-3">
      {memberPlans.map(plan => {
        const row = availability?.find(a => a.id === plan.id);
        return <PlanCard key={plan.id} plan={plan} left={row ? row.seatsLeft : null} open={open} />;
      })}
    </section>
    <section className="house-wrap pb-20 text-center"><p className="mx-auto max-w-2xl text-xs leading-7 text-muted-foreground">Payment is handled securely by Stripe. Membership renews monthly until you cancel. Your first scents are chosen after your first payment, from a private page we show you right after checkout.</p></section>
  </main><Footer /></div>;
}

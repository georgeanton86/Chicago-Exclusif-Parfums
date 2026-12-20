import { useEffect, useState } from "react";
import { Link } from "wouter";
import Header from "@/components/header";
import Footer from "@/components/footer";

export default function MembershipSuccess() {
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("session_id") ?? "";
    let tries = 0;
    const run = async () => {
      try {
        const response = await fetch(`/api/membership/session/${encodeURIComponent(id)}`, { cache: "no-store" });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || "We could not confirm your membership yet.");
        setToken(data.token);
        try { localStorage.setItem("cep-member-token", data.token); } catch { /* ignore */ }
      } catch (err) {
        tries += 1;
        if (tries < 4) window.setTimeout(run, 2500);
        else setError(err instanceof Error ? err.message : "We could not confirm your membership yet.");
      }
    };
    void run();
  }, []);
  return <div className="min-h-[100dvh]"><Header bar={false} /><main className="house-wrap mx-auto max-w-2xl pb-24 pt-40 text-center">
    <p className="eyebrow text-primary">Welcome</p>
    <h1 className="mt-5 font-serif text-5xl sm:text-7xl">You’re in.</h1>
    {!token && !error && <p className="mt-8 text-muted-foreground">Confirming your payment…</p>}
    {error && <p role="alert" className="mt-8 text-[#edaaa0]">{error} Your payment went through. Please keep your Stripe receipt and contact us if this page does not load.</p>}
    {token && <>
      <p className="mt-8 text-sm leading-8 text-muted-foreground">Your membership is active. Next, choose this month’s scent on your private member page. <strong className="text-foreground">Save this link</strong>: it is how you choose every month and manage billing.</p>
      <Link href={`/member/${token}`} className="house-button mt-8 inline-block">Choose my scent</Link>
      <p className="mt-6 break-all text-xs text-muted-foreground">{window.location.origin}/member/{token}</p>
    </>}
  </main><Footer /></div>;
}

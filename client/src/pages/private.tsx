import { useEffect, useState } from "react";
import { Link } from "wouter";
import Header from "@/components/header";
import Footer from "@/components/footer";
import { useShoppingCart } from "@/hooks/use-shopping-cart";
import { inventoryLimit } from "@shared/cart-inventory";
import { hardColognes, hardCologneSet, hardCologneSizes, hardColognePrices, rvltnVariants } from "@shared/rvltn";
import { clearAccess, getAccess, setBagPromo, unlockWithCode, type Access } from "@/lib/access";

const half = (price: string | number, percent: number) => (Number(price) * (100 - percent) / 100).toFixed(2);

function CodeForm({ onUnlocked }: { onUnlocked: (access: Access) => void }) {
  const [code, setCode] = useState(""); const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  return <form className="mx-auto mt-10 max-w-sm space-y-4" onSubmit={async e => {
    e.preventDefault(); setBusy(true); setError("");
    try { onUnlocked(await unlockWithCode(code)); } catch (err) { setError(err instanceof Error ? err.message : "That code isn’t valid."); } finally { setBusy(false); }
  }}>
    <label htmlFor="private-code" className="eyebrow block">Your access code</label>
    <input id="private-code" autoComplete="off" autoCapitalize="characters" spellCheck={false} value={code} onChange={e => { setCode(e.target.value); setError(""); }} className="w-full border border-border bg-transparent p-3 text-center font-serif text-3xl tracking-[.12em]" />
    {error && <p role="alert" className="text-sm text-[#edaaa0]">{error}</p>}
    <button type="submit" className="house-button w-full" disabled={busy || !code.trim()}>{busy ? "Checking…" : "Enter"}</button>
  </form>;
}

function Item({ name, image, options, percent }: { name: string; image: string; options: { id: string; label: string; price: string }[]; percent: number }) {
  const cart = useShoppingCart();
  const [index, setIndex] = useState(0);
  const [added, setAdded] = useState(false);
  const option = options[index];
  const ok = inventoryLimit(cart.variants.data?.find(v => v.id === option.id)) > 0;
  return <article className="flex flex-col border border-border bg-background p-5 md:p-6">
    <img src={image} alt={`${name} tin`} loading="lazy" className="w-full object-contain" />
    <h3 className="mt-5 font-serif text-3xl">{name}</h3>
    {options.length > 1 && <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label={`${name} size`}>{options.map((o, i) => <button key={o.id} type="button" className="size-choice" aria-pressed={index === i} onClick={() => { setIndex(i); setAdded(false); }}>{o.label}</button>)}</div>}
    <p className="mt-5 flex items-baseline gap-3"><span className="font-serif text-4xl text-primary">${half(option.price, percent)}</span><span className="text-sm text-muted-foreground line-through">${Number(option.price).toFixed(2)}</span></p>
    <button type="button" className="house-button mt-5" disabled={!ok || cart.variants.isError || cart.products.isLoading} onClick={() => { if (cart.add(option.id, 1)) setAdded(true); }}>{cart.variants.isLoading ? "Checking availability…" : ok ? "Add to bag · pre-sale" : "Unavailable"}</button>
    <p role="status" className="mt-2 text-xs">{added ? "Added. Open Bag above to review." : cart.error}</p>
  </article>;
}

export default function Private() {
  const [access, setAccess] = useState<Access | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setAccess(getAccess()); setReady(true);
    const meta = document.createElement("meta"); meta.name = "robots"; meta.content = "noindex, nofollow"; document.head.appendChild(meta);
    return () => { document.head.removeChild(meta); };
  }, []);
  useEffect(() => { if (access) setBagPromo(access.code); }, [access]);

  const tins = hardColognes.map(tin => ({ name: tin.name, image: tin.imageUrl, options: hardCologneSizes.map((grams, slot) => ({
    id: rvltnVariants.find(v => v.productId === tin.productId && parseInt(v.size, 10) === grams)!.id, label: `${grams} g`, price: hardColognePrices[slot] })) }));
  const set = { name: "Five tins · 30 g each", image: hardCologneSet.imageUrl, options: [{ id: hardCologneSet.variantId, label: "Set of 5", price: hardCologneSet.price }] };

  return <div className="min-h-[100dvh]"><Header /><main>
    <section className="border-b border-border bg-warm-gray"><div className="house-wrap pb-14 pt-40 text-center md:pb-20 md:pt-48">
      <p className="eyebrow text-primary">G. Anton Parfums Chicago / Private access</p>
      <h1 className="mx-auto mt-8 max-w-4xl font-serif text-6xl leading-[.95] sm:text-8xl">The <i className="text-primary">private</i> pathway.</h1>
      {!ready ? null : access ? <>
        <p className="mx-auto mt-8 max-w-xl text-sm leading-8 text-muted-foreground">You’re in. {access.percent}% off everything, applied automatically at checkout.</p>
        <span className="sold-label mt-6 inline-block">{access.percent}% off everything</span>
      </> : <>
        <p className="mx-auto mt-8 max-w-xl text-sm leading-8 text-muted-foreground">Enter your access code to see the private pathway.</p>
        <CodeForm onUnlocked={setAccess} />
      </>}
    </div></section>
    {access && <>
      <section className="house-wrap py-14 md:py-20">
        <p className="eyebrow text-primary">New drops</p>
        <h2 className="mt-4 font-serif text-5xl sm:text-6xl">First to see it.</h2>
        <p className="mt-6 max-w-xl text-sm leading-8 text-muted-foreground">New releases appear here first, for people with a code. Nothing new is on sale yet. When the next drop is ready, it goes up here with your {access.percent}% off.</p>
      </section>
      <section className="house-wrap pb-20">
        <p className="eyebrow text-primary">Available now / {access.percent}% off</p>
        <h2 className="mt-4 font-serif text-5xl sm:text-6xl">Hard colognes.</h2>
        <p className="mt-4 max-w-xl text-xs leading-6 text-muted-foreground">Pre-sale: paid in full now, no confirmed shipping date. Everything else has sold out.</p>
        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          <Item {...set} percent={access.percent} />
          {tins.map(tin => <Item key={tin.name} {...tin} percent={access.percent} />)}
        </div>
        <p className="mt-10 text-xs text-muted-foreground"><Link href="/shop" className="house-link">See regular pricing</Link> · <button type="button" className="house-link" onClick={() => { clearAccess(); setAccess(null); }}>Leave private access</button></p>
      </section>
    </>}
  </main><Footer /></div>;
}

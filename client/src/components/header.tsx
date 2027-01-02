import { Link } from "wouter";
import { useState } from "react";
import { Menu, X, ShoppingBag } from "lucide-react";
import { useShoppingCart } from "@/hooks/use-shopping-cart";
import Bag from "@/components/shopping-bag";
import Logo from "@/components/logo";
import { getAccess } from "@/lib/access";

interface HeaderProps { cartCount?: number; onCartClick?: () => void; bar?: boolean; }
export default function Header({ cartCount, onCartClick, bar = true }: HeaderProps = {}) {
  const [open, setOpen] = useState(false);
  const [bagOpen, setBagOpen] = useState(false);
  const cart = useShoppingCart();
  const count = cartCount ?? cart.count;
  const access = getAccess();
  const showBag = onCartClick ?? (() => setBagOpen(true));
  return <><header className="fixed inset-x-0 top-0 z-50 border-b border-border bg-background/95 backdrop-blur-md">
    {bar && <div className="border-b border-border bg-[#0b0b0a]"><p className="house-wrap flex h-8 items-center justify-center text-center eyebrow !text-[8px] text-primary sm:!text-[10px]"><span className="sm:hidden">Constellation Series sold out · Code 25ORION</span><span className="hidden sm:inline">The Constellation Series has sold out <span className="mx-2 opacity-50">·</span> Next series coming soon <span className="mx-2 opacity-50">·</span> Code 25ORION for 25% off</span></p></div>}
    <div className="house-wrap grid h-20 grid-cols-[1fr_auto_1fr] items-center gap-3 sm:h-24">
      <nav aria-label="Main navigation" className="hidden items-center gap-5 whitespace-nowrap lg:gap-7 md:flex">
        <Link href="/shop" className="eyebrow hover:text-primary">The collection</Link>
        <a href="/#about" className="eyebrow hover:text-primary">The house</a>
        <Link href="/membership" className="eyebrow hover:text-primary">Membership</Link>
        <Link href="/faq" className="eyebrow hover:text-primary">Questions</Link>
        {access && <Link href="/private" className="eyebrow text-primary">Private access</Link>}
      </nav>
      <button onClick={() => setOpen(!open)} className="justify-self-start p-2 md:hidden" aria-label={open ? "Close navigation" : "Open navigation"} aria-expanded={open}>{open ? <X size={22} /> : <Menu size={22} />}</button>
      <Logo />
      <button onClick={showBag} className="flex items-center gap-2 justify-self-end p-2 text-xs" aria-label={`Open bag, ${count} items`}><ShoppingBag size={18} /><span className="hidden sm:inline">Bag</span> ({count})</button>
    </div>
    {open && <nav aria-label="Mobile navigation" className="house-wrap flex flex-col gap-6 border-t border-border py-7 md:hidden">
      <Link href="/shop" onClick={() => setOpen(false)} className="eyebrow">The collection</Link><a href="/#about" onClick={() => setOpen(false)} className="eyebrow">The house</a><Link href="/membership" onClick={() => setOpen(false)} className="eyebrow">Membership</Link><Link href="/faq" onClick={() => setOpen(false)} className="eyebrow">Questions</Link><Link href="/policy" onClick={() => setOpen(false)} className="eyebrow">Policies</Link>
    </nav>}
  </header><Bag open={bagOpen} onOpenChange={setBagOpen} /></>;
}

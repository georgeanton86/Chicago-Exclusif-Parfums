import { Link } from "wouter";

const gold = "bg-gradient-to-b from-[#f6e2ae] via-[#d6b06c] to-[#a37b3a] bg-clip-text text-transparent";

/** The house lockup, matching the bottle labels: G. ANTON / PARFUMS · CHICAGO. */
export default function Logo({ size = "header", onClick }: { size?: "header" | "footer"; onClick?: () => void }) {
  const big = size === "footer";
  return <Link href="/" onClick={onClick} aria-label="G. Anton Parfums Chicago home" className="inline-flex flex-col items-center leading-none">
    <span className={`logo-type font-semibold pl-[.3em] ${gold} ${big ? "text-[34px] tracking-[.3em] sm:text-[46px]" : "text-[21px] tracking-[.3em] sm:text-[30px]"}`}>G. ANTON</span>
    <span className={`flex items-center gap-3 text-primary ${big ? "mt-3" : "mt-2"}`} aria-hidden="true">
      <i className={`block h-px bg-[#c9a76b99] ${big ? "w-10" : "w-4 sm:w-8"}`} />
      <span className={`logo-type ${big ? "text-[11px] tracking-[.6em] sm:text-[12px]" : "text-[7.5px] tracking-[.55em] sm:text-[9px]"}`}>PARFUMS · CHICAGO</span>
      <i className={`block h-px bg-[#c9a76b99] ${big ? "w-10" : "w-4 sm:w-8"}`} />
    </span>
  </Link>;
}

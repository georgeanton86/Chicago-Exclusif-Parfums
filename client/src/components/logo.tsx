import { Link } from "wouter";

/** The house lockup, exactly as designed: G. ANTON / PARFUMS / CHICAGO in gold. */
export default function Logo({ size = "header", onClick }: { size?: "header" | "footer"; onClick?: () => void }) {
  const big = size === "footer";
  return <Link href="/" onClick={onClick} aria-label="G. Anton Parfums Chicago home" className="inline-block shrink-0">
    <img
      src={big ? "/wordmark-large.png" : "/wordmark.png"}
      alt="G. Anton Parfums Chicago"
      className={big ? "h-auto w-[300px] max-w-full sm:w-[420px]" : "h-auto w-[190px] sm:w-[250px]"}
    />
  </Link>;
}

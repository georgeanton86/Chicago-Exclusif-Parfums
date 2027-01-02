import { registerHiddenCode } from "@shared/promotions";

const key = "cep-access";
export type Access = { code: string; percent: number };

/** The private code this browser has unlocked, if any. The server still re-checks it when paying. */
export function getAccess(): Access | null {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "null");
    if (data && typeof data.code === "string" && Number.isFinite(data.percent) && data.percent > 0 && data.percent <= 90) return data;
  } catch { /* storage may be blocked or malformed */ }
  return null;
}

// So prices shown in the bag and at checkout match what the server will charge.
const existing = getAccess();
if (existing) registerHiddenCode(existing.code, existing.percent);

/** Asks the server whether a code is valid. On success the code is remembered and added to the bag. */
export async function unlockWithCode(input: string): Promise<Access> {
  const response = await fetch("/api/access/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: input }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw new Error(data.message || "That code isn’t valid.");
  const access: Access = { code: data.code, percent: data.percent };
  registerHiddenCode(access.code, access.percent);
  try { localStorage.setItem(key, JSON.stringify(access)); } catch { /* ignore */ }
  setBagPromo(access.code);
  return access;
}

/** Puts a promo code on the saved bag so checkout applies it automatically. */
export function setBagPromo(code: string | null) {
  try {
    const saved = JSON.parse(localStorage.getItem("checkoutCart") ?? "null") ?? {};
    localStorage.setItem("checkoutCart", JSON.stringify({ cart: Array.isArray(saved.cart) ? saved.cart : [], checkoutKey: saved.checkoutKey || crypto.randomUUID(), promoCode: code }));
    window.dispatchEvent(new Event("rvltn-cart"));
  } catch { /* ignore */ }
}

export function clearAccess() {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
  setBagPromo(null);
}

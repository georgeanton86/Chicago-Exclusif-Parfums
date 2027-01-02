import { shippingCentsForSubtotal } from "./commerce";

// Temporary purchase codes: turn this off after the owner's trial purchase.
// This is a manual switch, not a single-use redemption limit.
export const trialPromotionsEnabled = false;
export const minimumCardChargeCents = 50;

/**
 * Private access codes (for example the code that unlocks the private pathway). They are NOT in the source,
 * because the repository is public. The server loads them from the ACCESS_CODES setting at startup, and the
 * browser learns a code's percentage only after the server has verified it.
 */
const hiddenCodes = new Map<string, number>();
export function registerHiddenCode(code: string, percent: number) {
  const key = code.trim().toUpperCase();
  if (key && Number.isFinite(percent) && percent > 0 && percent <= 90) hiddenCodes.set(key, Math.round(percent));
}
export function clearHiddenCodes() { hiddenCodes.clear(); }

export function parsePromoCodes(value?: string | null): string[] {
  const codes = Array.from(new Set((value ?? "").toUpperCase().trim().split(/[\s,+]+/).filter(Boolean)));
  const allowed = [...(trialPromotionsEnabled ? ["WELCOME10", "10OFFNOW", "25ORION", "FREESHIP", "99OFF"] : ["WELCOME10", "10OFFNOW", "25ORION"]), ...Array.from(hiddenCodes.keys())];
  if (codes.some(code => !allowed.includes(code))) throw new Error("Promo code is invalid or no longer available.");
  if (codes.filter(code => code !== "FREESHIP").length > 1) {
    throw new Error("Use only one percentage discount code. Free shipping can be combined with it.");
  }
  return codes;
}

export function cartPricing(subtotalCents: number, setDiscountCents: number, promoCode?: string | null) {
  const codes = parsePromoCodes(promoCode);
  const hiddenPercent = Math.max(0, ...codes.map(code => hiddenCodes.get(code) ?? 0));
  const discountPercent = hiddenPercent || (codes.includes("99OFF") ? 99 : codes.includes("25ORION") ? 25 : codes.includes("WELCOME10") || codes.includes("10OFFNOW") ? 10 : 0);
  const merchandiseCents = Math.max(0, subtotalCents - setDiscountCents);
  const discountCents = Math.round(merchandiseCents * discountPercent / 100);
  const shippingCents = codes.includes("FREESHIP") ? 0 : shippingCentsForSubtotal(subtotalCents);
  return {
    codes, discountPercent, discountCents, shippingCents,
    totalCents: merchandiseCents - discountCents + shippingCents,
  };
}

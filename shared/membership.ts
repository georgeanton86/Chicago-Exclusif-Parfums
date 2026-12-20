import { hardColognes } from "./rvltn";

export type MemberPlanId = "tin" | "spray" | "duo";
export type Pick = "tin" | "spray";

export type MemberPlan = {
  id: MemberPlanId;
  name: string;
  /** Monthly plan price in cents, before shipping. */
  priceCents: number;
  /** Monthly shipping in cents. Zero means free shipping. */
  shippingCents: number;
  /** Maximum number of active members on this plan. */
  seats: number;
  /** What the member chooses each month. */
  picks: Pick[];
  summary: string;
};

export const memberPlans: MemberPlan[] = [
  { id: "tin", name: "The Tin", priceCents: 4500, shippingCents: 799, seats: 50, picks: ["tin"], summary: "One 30 g hard cologne tin every month." },
  { id: "spray", name: "The Spray", priceCents: 7500, shippingCents: 799, seats: 50, picks: ["spray"], summary: "One 30 mL spray every month." },
  { id: "duo", name: "The Spray + Tin", priceCents: 11000, shippingCents: 0, seats: 50, picks: ["spray", "tin"], summary: "One 30 mL spray and one 30 g tin every month. Free shipping." },
];

export function memberPlan(id: string): MemberPlan | undefined {
  return memberPlans.find(plan => plan.id === id);
}
export function monthlyTotalCents(plan: MemberPlan): number {
  return plan.priceCents + plan.shippingCents;
}
export const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** Days a member has to choose after each payment. After that, the house chooses. */
export const choiceWindowDays = 7;

/**
 * What a member can choose from each month. Edit this list to change the lineup.
 * Tins are the five hard colognes; sprays are the Constellation Series.
 */
export const memberLineup: Record<Pick, { slug: string; name: string }[]> = {
  tin: hardColognes.map(tin => ({ slug: tin.slug, name: tin.name })),
  spray: [
    { slug: "draconis", name: "DRACONIS" },
    { slug: "scorpio", name: "SCORPIO" },
    { slug: "hercules", name: "HERCULES" },
  ],
};

export type Choice = Partial<Record<Pick, string>>;

/** A valid choice has exactly one option per item in the plan, and every option is on the lineup. */
export function validateChoice(plan: MemberPlan, choice: unknown): { ok: true; choice: Choice } | { ok: false; message: string } {
  if (!choice || typeof choice !== "object") return { ok: false, message: "Choose your scent." };
  const given = choice as Record<string, unknown>;
  const clean: Choice = {};
  for (const pick of plan.picks) {
    const slug = given[pick];
    if (typeof slug !== "string" || !memberLineup[pick].some(option => option.slug === slug))
      return { ok: false, message: pick === "tin" ? "Choose a tin." : "Choose a spray." };
    clean[pick] = slug;
  }
  for (const key of Object.keys(given))
    if (!plan.picks.includes(key as Pick)) return { ok: false, message: "That item is not part of your plan." };
  return { ok: true, choice: clean };
}

export function choiceLabel(choice: Choice | null | undefined): string {
  if (!choice) return "";
  return (["spray", "tin"] as Pick[])
    .filter(pick => choice[pick])
    .map(pick => `${pick === "spray" ? "Spray" : "Tin"}: ${memberLineup[pick].find(o => o.slug === choice[pick])?.name ?? choice[pick]}`)
    .join(" · ");
}

/** The renewal terms shown before payment and again on Stripe's payment page. */
export function renewalTerms(plan: MemberPlan): string {
  const total = dollars(monthlyTotalCents(plan));
  return `You will be charged ${total} today and then every month until you cancel. Cancel any time from your member page and no further charge is made. Sales are final except where required by law.`;
}

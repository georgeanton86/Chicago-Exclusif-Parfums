import { hardColognes } from "./rvltn";

export type MemberPlanId = "bronze" | "silver" | "gold" | "platinum" | "diamond";
/** What a member chooses each month: two sprays (they may match) and one hard cologne. */
export type Pick = "spray" | "spray2" | "tin";

export type MemberPlan = {
  id: MemberPlanId;
  name: string;
  /** Founding price per month in cents, before shipping. Locked for as long as the member stays. */
  priceCents: number;
  /** The regular price after founding seats close (about 30% above the founding price). */
  regularCents: number;
  /** Monthly shipping in cents. Zero means free shipping. */
  shippingCents: number;
  /** Maximum number of active members on this plan. */
  seats: number;
  sprayMl: number;
  tinGrams: number;
  picks: Pick[];
  summary: string;
};

const allPicks: Pick[] = ["spray", "spray2", "tin"];
const makePlan = (id: MemberPlanId, name: string, priceCents: number, regularCents: number, shippingCents: number, seats: number, sprayMl: number, tinGrams: number): MemberPlan => ({
  id, name, priceCents, regularCents, shippingCents, seats, sprayMl, tinGrams, picks: allPicks,
  summary: `Two ${sprayMl} mL sprays and ${tinGrams} g of hard cologne every month.`,
});

/** Founding memberships, smallest to largest. Prices, seats and sizes are all set here. */
export const memberPlans: MemberPlan[] = [
  makePlan("bronze", "Bronze", 4999, 7199, 799, 10, 10, 10),
  makePlan("silver", "Silver", 7499, 10799, 799, 10, 20, 20),
  makePlan("gold", "Gold", 9900, 14199, 0, 10, 30, 40),
  makePlan("platinum", "Platinum", 14999, 21499, 0, 10, 50, 70),
  makePlan("diamond", "Diamond", 19900, 28499, 0, 5, 100, 100),
];

export function memberPlan(id: string): MemberPlan | undefined {
  return memberPlans.find(p => p.id === id);
}
export function monthlyTotalCents(p: MemberPlan): number {
  return p.priceCents + p.shippingCents;
}
export const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** Days a member has to choose after each payment. After that, the house chooses. */
export const choiceWindowDays = 7;

/**
 * What a member can choose from each month. Edit this list to change the lineup.
 * Tins are the five hard colognes; sprays are the Constellation Series.
 */
export const memberLineup: Record<"spray" | "tin", { slug: string; name: string }[]> = {
  tin: hardColognes.map(tin => ({ slug: tin.slug, name: tin.name })),
  spray: [
    { slug: "draconis", name: "DRACONIS" },
    { slug: "scorpio", name: "SCORPIO" },
    { slug: "hercules", name: "HERCULES" },
  ],
};
export const lineupFor = (pick: Pick) => (pick === "tin" ? memberLineup.tin : memberLineup.spray);

export type Choice = Partial<Record<Pick, string>>;

const pickName: Record<Pick, string> = { spray: "Spray 1", spray2: "Spray 2", tin: "Hard cologne" };
export const pickTitle = (pick: Pick, p: { sprayMl: number; tinGrams: number }) =>
  pick === "tin" ? `Your hard cologne (${p.tinGrams} g)` : `${pickName[pick]} (${p.sprayMl} mL)`;

/** A valid choice has exactly one option per item in the plan, and every option is on the lineup. */
export function validateChoice(p: MemberPlan, choice: unknown): { ok: true; choice: Choice } | { ok: false; message: string } {
  if (!choice || typeof choice !== "object") return { ok: false, message: "Choose your scents." };
  const given = choice as Record<string, unknown>;
  const clean: Choice = {};
  for (const pick of p.picks) {
    const slug = given[pick];
    if (typeof slug !== "string" || !lineupFor(pick).some(option => option.slug === slug))
      return { ok: false, message: `Choose ${pick === "tin" ? "a hard cologne" : pickName[pick].toLowerCase()}.` };
    clean[pick] = slug;
  }
  for (const key of Object.keys(given))
    if (!p.picks.includes(key as Pick)) return { ok: false, message: "That item is not part of your plan." };
  return { ok: true, choice: clean };
}

export function choiceLabel(choice: Choice | null | undefined): string {
  if (!choice) return "";
  return (["spray", "spray2", "tin"] as Pick[])
    .filter(pick => choice[pick])
    .map(pick => `${pickName[pick]}: ${lineupFor(pick).find(o => o.slug === choice[pick])?.name ?? choice[pick]}`)
    .join(" · ");
}

/** The renewal terms shown before payment and again on Stripe's payment page. */
export function renewalTerms(p: MemberPlan): string {
  const total = dollars(monthlyTotalCents(p));
  return `You will be charged ${total} today and then every month until you cancel. Your founding price stays the same for as long as your membership stays active. Cancel any time from your member page and no further charge is made. Sales are final except where required by law.`;
}

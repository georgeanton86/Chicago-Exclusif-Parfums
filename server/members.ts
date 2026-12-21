import { randomBytes } from "crypto";
import { Pool } from "pg";
import type Stripe from "stripe";
import {
  choiceWindowDays, memberPlan, memberPlans, monthlyTotalCents, renewalTerms, validateChoice,
  type Choice, type MemberPlan, type MemberPlanId,
} from "@shared/membership";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

/**
 * Tables for memberships. Created on first use (idempotent), because the production database on
 * Vercel has no separate migration step. The same SQL lives in migrations/0003_members.sql.
 */
export const membersDdl = `CREATE TABLE IF NOT EXISTS members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stripe_customer_id text NOT NULL,
  stripe_subscription_id text NOT NULL UNIQUE,
  checkout_session_id text UNIQUE,
  plan text NOT NULL,
  email text NOT NULL,
  name text NOT NULL,
  shipping jsonb NOT NULL,
  status text NOT NULL DEFAULT 'active',
  access_token text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  canceled_at timestamptz
);
CREATE TABLE IF NOT EXISTS member_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES members(id),
  invoice_id text NOT NULL UNIQUE,
  period text NOT NULL,
  paid_at timestamptz NOT NULL DEFAULT now(),
  choose_by timestamptz NOT NULL,
  choice jsonb,
  chosen_at timestamptz,
  amount_cents integer NOT NULL
);`;

let ready: Promise<void> | undefined;
export function ensureMemberTables(): Promise<void> {
  ready ??= pool.query(membersDdl).then(() => undefined, error => { ready = undefined; throw error; });
  return ready;
}

/** Joining is off until the owner sets MEMBERSHIP_OPEN=true (after switching on Stripe's customer portal and testing). */
export function membershipOpen(): boolean {
  return process.env.MEMBERSHIP_OPEN === "true";
}

export class MembershipError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export type MemberRow = {
  id: string; stripe_customer_id: string; stripe_subscription_id: string; plan: MemberPlanId;
  email: string; name: string; shipping: unknown; status: string; access_token: string;
  created_at: Date; canceled_at: Date | null;
};
export type CycleRow = {
  id: string; member_id: string; invoice_id: string; period: string; paid_at: Date; choose_by: Date;
  choice: Choice | null; chosen_at: Date | null; amount_cents: number;
};

/** Members who hold a seat. Past-due members keep their seat until the subscription is canceled. */
const SEAT_STATUSES = ["active", "past_due"];

export async function seatsTaken(): Promise<Record<MemberPlanId, number>> {
  await ensureMemberTables();
  const result = await pool.query(
    `SELECT plan, COUNT(*)::int AS taken FROM members WHERE status = ANY($1) GROUP BY plan`, [SEAT_STATUSES]);
  const taken = Object.fromEntries(memberPlans.map(p => [p.id, 0])) as Record<MemberPlanId, number>;
  for (const row of result.rows) if (row.plan in taken) taken[row.plan as MemberPlanId] = row.taken;
  return taken;
}

export async function planAvailability() {
  const taken = await seatsTaken();
  return memberPlans.map(plan => ({ id: plan.id, seats: plan.seats, seatsLeft: Math.max(0, plan.seats - taken[plan.id]) }));
}

/** Creates a Stripe Checkout page for a monthly subscription. Nothing is charged until the customer pays there. */
export async function createMembershipCheckout(
  stripe: Pick<Stripe, "checkout">, planId: string, acknowledged: boolean, baseUrl: string,
): Promise<string> {
  if (!membershipOpen()) throw new MembershipError("Memberships are opening soon.", 503);
  const plan = memberPlan(planId);
  if (!plan) throw new MembershipError("Unknown plan.");
  if (acknowledged !== true) throw new MembershipError("Please accept the monthly renewal terms.");
  const availability = (await planAvailability()).find(item => item.id === plan.id)!;
  if (availability.seatsLeft <= 0) throw new MembershipError("This plan is full.", 409);

  const recurring = { interval: "month" as const };
  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [{
    quantity: 1,
    price_data: { currency: "usd", unit_amount: plan.priceCents, recurring,
      product_data: { name: `G. Anton Parfums Chicago founding membership — ${plan.name}`, description: plan.summary } },
  }];
  if (plan.shippingCents > 0) lineItems.push({
    quantity: 1,
    price_data: { currency: "usd", unit_amount: plan.shippingCents, recurring, product_data: { name: "Monthly shipping" } },
  });
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: lineItems,
    shipping_address_collection: { allowed_countries: ["US"] },
    billing_address_collection: "auto",
    metadata: { plan: plan.id, kind: "membership" },
    subscription_data: { metadata: { plan: plan.id, kind: "membership" } },
    custom_text: { submit: { message: renewalTerms(plan) } },
    success_url: `${baseUrl}/membership/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${baseUrl}/membership`,
  });
  if (!session.url) throw new MembershipError("Could not start checkout.", 502);
  return session.url;
}

function idOf(value: string | { id?: string } | null | undefined): string | null {
  return !value ? null : typeof value === "string" ? value : value.id ?? null;
}

function utcMonth(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 7);
}

/** Subscription id of an invoice, for both older and newer Stripe API shapes. */
export function invoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  const legacy = (invoice as unknown as { subscription?: string | { id: string } | null }).subscription;
  return idOf(invoice.parent?.subscription_details?.subscription) ?? idOf(legacy);
}

/**
 * Creates (or finds) the member for a completed subscription Checkout Session.
 * Safe to call many times: the webhook and the success page both call it.
 */
export async function upsertMemberFromSession(
  stripe: Pick<Stripe, "checkout" | "invoices">, sessionId: string,
): Promise<MemberRow> {
  await ensureMemberTables();
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (session.mode !== "subscription" || session.metadata?.kind !== "membership")
    throw new MembershipError("This is not a membership checkout.", 400);
  if (session.status !== "complete" || session.payment_status !== "paid")
    throw new MembershipError("This membership has not been paid yet.", 402);
  const plan = memberPlan(session.metadata?.plan ?? "");
  const subscriptionId = idOf(session.subscription);
  const customerId = idOf(session.customer);
  const shipping = session.collected_information?.shipping_details;
  const email = session.customer_details?.email;
  if (!plan || !subscriptionId || !customerId || !email || !shipping?.address?.line1)
    throw new MembershipError("The membership is missing details.", 422);

  const token = randomBytes(32).toString("base64url");
  const inserted = await pool.query(
    `INSERT INTO members (stripe_customer_id, stripe_subscription_id, checkout_session_id, plan, email, name, shipping, access_token)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
     ON CONFLICT (stripe_subscription_id) DO NOTHING RETURNING *`,
    [customerId, subscriptionId, session.id, plan.id, email, shipping.name || session.customer_details?.name || email,
      JSON.stringify({ name: shipping.name, address: shipping.address }), token],
  );
  const member: MemberRow = inserted.rows[0]
    ?? (await pool.query(`SELECT * FROM members WHERE stripe_subscription_id = $1`, [subscriptionId])).rows[0];

  // The first payment's invoice is the first monthly cycle.
  const invoiceId = idOf(session.invoice);
  if (invoiceId) {
    const invoice = await stripe.invoices.retrieve(invoiceId);
    await recordCycle(member, invoice);
  }
  return member;
}

/** Records a paid invoice as one monthly cycle (one box to send). Duplicate events change nothing. */
export async function recordCycle(member: MemberRow, invoice: Stripe.Invoice): Promise<boolean> {
  if (invoice.status !== "paid" || invoice.amount_paid <= 0) return false;
  const paidAt = invoice.status_transitions?.paid_at ?? invoice.created;
  const result = await pool.query(
    `INSERT INTO member_cycles (member_id, invoice_id, period, paid_at, choose_by, amount_cents)
     VALUES ($1, $2, $3, to_timestamp($4), to_timestamp($4) + ($5 || ' days')::interval, $6)
     ON CONFLICT (invoice_id) DO NOTHING RETURNING id`,
    [member.id, invoice.id, utcMonth(paidAt), paidAt, String(choiceWindowDays), invoice.amount_paid],
  );
  return result.rowCount === 1;
}

export async function memberBySubscription(subscriptionId: string): Promise<MemberRow | undefined> {
  await ensureMemberTables();
  return (await pool.query(`SELECT * FROM members WHERE stripe_subscription_id = $1`, [subscriptionId])).rows[0];
}

/** Handles the Stripe events that matter for memberships. Other events are ignored. */
export async function handleMembershipEvent(stripe: Stripe, event: { type: string; data: { object: any } }) {
  const object = event.data.object;
  if (event.type === "checkout.session.completed") {
    if (object.mode === "subscription" && object.metadata?.kind === "membership") await upsertMemberFromSession(stripe, object.id);
    return;
  }
  if (event.type === "invoice.paid" || event.type === "invoice.payment_succeeded") {
    const invoice = await stripe.invoices.retrieve(object.id);
    const subscriptionId = invoiceSubscriptionId(invoice);
    if (!subscriptionId) return;
    let member = await memberBySubscription(subscriptionId);
    if (!member) {
      // The invoice can arrive before the checkout event. Find the checkout that created this subscription.
      const sessions = await stripe.checkout.sessions.list({ subscription: subscriptionId, limit: 1 });
      const session = sessions.data[0];
      if (!session || session.metadata?.kind !== "membership") return; // not one of our memberships
      member = await upsertMemberFromSession(stripe, session.id);
    }
    await recordCycle(member, invoice);
    return;
  }
  if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    if (object.metadata?.kind !== "membership") return;
    const status = event.type === "customer.subscription.deleted" ? "canceled"
      : ["active", "trialing"].includes(object.status) ? "active"
      : object.status === "past_due" ? "past_due" : "canceled";
    await ensureMemberTables();
    await pool.query(
      `UPDATE members SET status = $2, canceled_at = CASE WHEN $2 = 'canceled' THEN COALESCE(canceled_at, now()) ELSE NULL END
       WHERE stripe_subscription_id = $1`, [object.id, status]);
  }
}

export async function memberByToken(token: string): Promise<MemberRow | undefined> {
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) return undefined;
  await ensureMemberTables();
  return (await pool.query(`SELECT * FROM members WHERE access_token = $1`, [token])).rows[0];
}

export async function currentCycle(memberId: string): Promise<CycleRow | undefined> {
  return (await pool.query(
    `SELECT * FROM member_cycles WHERE member_id = $1 ORDER BY paid_at DESC LIMIT 1`, [memberId])).rows[0];
}

export async function memberView(member: MemberRow) {
  const plan = memberPlan(member.plan) as MemberPlan;
  const cycle = await currentCycle(member.id);
  const open = cycle && !cycle.choice && new Date(cycle.choose_by).getTime() > Date.now();
  return {
    name: member.name, email: member.email, status: member.status,
    plan: { id: plan.id, name: plan.name, picks: plan.picks, sprayMl: plan.sprayMl, tinGrams: plan.tinGrams, monthlyCents: monthlyTotalCents(plan) },
    cycle: cycle ? {
      period: cycle.period, paidAt: cycle.paid_at, chooseBy: cycle.choose_by, choice: cycle.choice,
      chosenAt: cycle.chosen_at, canChoose: Boolean(open && member.status !== "canceled"),
      housePick: !cycle.choice && new Date(cycle.choose_by).getTime() <= Date.now(),
    } : null,
  };
}

/** Saves the member's choice for their current month. Allowed once, until the choice window closes. */
export async function chooseForCurrentCycle(member: MemberRow, choice: unknown): Promise<Choice> {
  const plan = memberPlan(member.plan) as MemberPlan;
  const checked = validateChoice(plan, choice);
  if (!checked.ok) throw new MembershipError(checked.message, 400);
  if (member.status === "canceled") throw new MembershipError("This membership is canceled.", 409);
  const cycle = await currentCycle(member.id);
  if (!cycle) throw new MembershipError("Your first payment has not been recorded yet. Try again in a minute.", 409);
  if (cycle.choice) throw new MembershipError("You already chose this month. Your choice is final.", 409);
  if (new Date(cycle.choose_by).getTime() <= Date.now())
    throw new MembershipError("The choosing window for this month has closed. We will choose for you.", 409);
  const updated = await pool.query(
    `UPDATE member_cycles SET choice = $2::jsonb, chosen_at = now() WHERE id = $1 AND choice IS NULL RETURNING id`,
    [cycle.id, JSON.stringify(checked.choice)]);
  if (updated.rowCount !== 1) throw new MembershipError("You already chose this month. Your choice is final.", 409);
  return checked.choice;
}

export async function billingPortalUrl(stripe: Pick<Stripe, "billingPortal">, member: MemberRow, baseUrl: string): Promise<string> {
  const session = await stripe.billingPortal.sessions.create({
    customer: member.stripe_customer_id, return_url: `${baseUrl}/member/${member.access_token}`,
  });
  return session.url;
}

/** Everything the owner needs: each member and their latest month. */
export async function listMembersForAdmin() {
  await ensureMemberTables();
  const rows = (await pool.query(
    `SELECT m.*, c.period, c.paid_at, c.choose_by, c.choice, c.chosen_at, c.amount_cents
     FROM members m LEFT JOIN LATERAL (
       SELECT * FROM member_cycles WHERE member_id = m.id ORDER BY paid_at DESC LIMIT 1
     ) c ON true ORDER BY m.created_at DESC`)).rows;
  const taken = await seatsTaken();
  return {
    seats: memberPlans.map(plan => ({ id: plan.id, name: plan.name, taken: taken[plan.id], seats: plan.seats })),
    members: rows.map(row => ({
      id: row.id, name: row.name, email: row.email, plan: row.plan, status: row.status, shipping: row.shipping,
      joinedAt: row.created_at,
      cycle: row.period ? {
        period: row.period, paidAt: row.paid_at, chooseBy: row.choose_by, choice: row.choice, chosenAt: row.chosen_at,
        amountCents: row.amount_cents, housePick: !row.choice && new Date(row.choose_by).getTime() <= Date.now(),
      } : null,
    })),
  };
}

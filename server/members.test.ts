import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { Pool } from "pg";
import {
  MembershipError, chooseForCurrentCycle, createMembershipCheckout, currentCycle, ensureMemberTables, handleMembershipEvent,
  listMembersForAdmin, memberByToken, memberView, membersDdl, planAvailability, upsertMemberFromSession,
} from "./members";
import { handlePaymentIntentNotification } from "./payments";
import { memberPlans, validateChoice, memberPlan, monthlyTotalCents } from "../shared/membership";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for membership tests");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
process.env.MEMBERSHIP_OPEN = "true";
const NOW = Math.floor(Date.now() / 1000);

before(async () => {
  await ensureMemberTables();
  await pool.query("DELETE FROM member_cycles; DELETE FROM members;");
});

type Fake = {
  sessions: Record<string, any>; invoices: Record<string, any>; created: any[]; list: any[];
  stripe: any;
};
function fake(): Fake {
  const f: Fake = { sessions: {}, invoices: {}, created: [], list: [], stripe: null };
  f.stripe = {
    checkout: { sessions: {
      create: async (params: any) => { f.created.push(params); return { url: "https://checkout.stripe.test/c/pay_1" }; },
      retrieve: async (id: string) => f.sessions[id],
      list: async (params: any) => { f.list.push(params); return { data: Object.values(f.sessions).filter((s: any) => s.subscription === params.subscription) }; },
    } },
    invoices: { retrieve: async (id: string) => f.invoices[id] },
  };
  return f;
}
let counter = 0;
function paidSession(plan: string, over: Record<string, any> = {}) {
  counter += 1;
  return {
    id: `cs_test_${counter}`, mode: "subscription", status: "complete", payment_status: "paid",
    metadata: { kind: "membership", plan }, subscription: `sub_${counter}`, customer: `cus_${counter}`, invoice: `in_${counter}`,
    customer_details: { email: `member${counter}@example.com`, name: `Member ${counter}` },
    collected_information: { shipping_details: { name: `Member ${counter}`, address: { line1: "1 Main St", city: "Chicago", state: "IL", postal_code: "60601", country: "US" } } },
    ...over,
  };
}
const paidInvoice = (id: string, subscription: string, amount = 4500) => ({
  id, status: "paid", amount_paid: amount, created: NOW, status_transitions: { paid_at: NOW },
  parent: { subscription_details: { subscription } },
});

test("the SQL run at startup matches the migration file", () => {
  assert.equal(readFileSync("migrations/0003_members.sql", "utf8").trim(), membersDdl.trim());
});

test("plans: founding prices, seats, sizes, and choices must match the plan", () => {
  assert.deepEqual(memberPlans.map(p => monthlyTotalCents(p)), [5798, 8298, 9900, 14999, 19900]);
  assert.deepEqual(memberPlans.map(p => p.seats), [10, 10, 10, 10, 5]);
  assert.deepEqual(memberPlans.map(p => [p.sprayMl, p.tinGrams]), [[10, 10], [20, 20], [30, 40], [50, 70], [100, 100]]);
  for (const p of memberPlans) assert.ok(p.regularCents / p.priceCents >= 1.42 && p.regularCents / p.priceCents <= 1.45, `${p.id} regular price is about 30% above the founding price`);
  const gold = memberPlan("gold")!;
  const full = { spray: "draconis", spray2: "draconis", tin: "wild-swim" };
  assert.equal(validateChoice(gold, full).ok, true, "the same spray twice is allowed");
  assert.equal(validateChoice(gold, { ...full, spray2: "scorpio" }).ok, true);
  assert.equal(validateChoice(gold, { spray: "draconis", tin: "wild-swim" }).ok, false, "both sprays are needed");
  assert.equal(validateChoice(gold, { ...full, tin: "not-a-tin" }).ok, false);
  assert.equal(validateChoice(gold, { ...full, spray: "wild-swim" }).ok, false, "a tin is not a spray");
  assert.equal(validateChoice(gold, { ...full, extra: "x" }).ok, false);
  assert.equal(validateChoice(gold, null).ok, false);
});

test("checkout: needs consent, builds the right monthly Stripe session, and sends the customer to Stripe", async () => {
  const f = fake();
  await assert.rejects(() => createMembershipCheckout(f.stripe, "bronze", false, "https://x.test"), /renewal terms/);
  await assert.rejects(() => createMembershipCheckout(f.stripe, "copper", true, "https://x.test"), /Unknown plan/);
  assert.equal(f.created.length, 0);

  const url = await createMembershipCheckout(f.stripe, "silver", true, "https://x.test");
  assert.equal(url, "https://checkout.stripe.test/c/pay_1");
  const p = f.created[0];
  assert.equal(p.mode, "subscription");
  assert.deepEqual(p.line_items.map((l: any) => [l.price_data.unit_amount, l.price_data.recurring.interval]), [[7499, "month"], [799, "month"]]);
  assert.deepEqual(p.shipping_address_collection.allowed_countries, ["US"]);
  assert.equal(p.metadata.plan, "silver");
  assert.equal(p.subscription_data.metadata.kind, "membership");
  assert.match(p.custom_text.submit.message, /\$82\.98 today and then every month until you cancel\. Your founding price stays the same/);
  assert.equal(p.success_url, "https://x.test/membership/success?session_id={CHECKOUT_SESSION_ID}");

  await createMembershipCheckout(f.stripe, "diamond", true, "https://x.test");
  assert.equal(f.created[1].line_items.length, 1, "Diamond ships free, so it has no shipping line");
  assert.equal(f.created[1].line_items[0].price_data.unit_amount, 19900);
});

test("payment, then the member: unpaid or foreign sessions are refused; paid ones create one member and one cycle, once", async () => {
  const f = fake();
  const unpaid = paidSession("bronze", { payment_status: "unpaid" });
  f.sessions[unpaid.id] = unpaid;
  await assert.rejects(() => upsertMemberFromSession(f.stripe, unpaid.id), (e: any) => e instanceof MembershipError && e.status === 402);
  const foreign = paidSession("bronze", { metadata: { plan: "bronze" } });
  f.sessions[foreign.id] = foreign;
  await assert.rejects(() => upsertMemberFromSession(f.stripe, foreign.id), /not a membership/);

  const s = paidSession("bronze");
  f.sessions[s.id] = s; f.invoices[s.invoice] = paidInvoice(s.invoice, s.subscription, 5798);
  const a = await upsertMemberFromSession(f.stripe, s.id);
  const b = await upsertMemberFromSession(f.stripe, s.id); // success page + webhook both call this
  assert.equal(a.id, b.id);
  assert.equal(a.access_token, b.access_token);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM members WHERE stripe_subscription_id = $1", [s.subscription])).rows[0].n, 1);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM member_cycles WHERE member_id = $1", [a.id])).rows[0].n, 1);
  const cycle = (await currentCycle(a.id))!;
  assert.equal(cycle.amount_cents, 5798);
  assert.ok(new Date(cycle.choose_by).getTime() - new Date(cycle.paid_at).getTime() >= 6.9 * 86_400_000);
  assert.equal((await memberByToken(a.access_token))?.id, a.id);
  assert.equal(await memberByToken("short"), undefined);
});

test("choosing: valid pick is saved once and final; wrong options and a closed window are refused", async () => {
  const f = fake();
  const s = paidSession("gold");
  f.sessions[s.id] = s; f.invoices[s.invoice] = paidInvoice(s.invoice, s.subscription, 9900);
  const member = await upsertMemberFromSession(f.stripe, s.id);

  let view = await memberView(member);
  assert.equal(view.cycle?.canChoose, true);
  await assert.rejects(() => chooseForCurrentCycle(member, { tin: "wild-swim" }), /Choose spray 1/);
  await assert.rejects(() => chooseForCurrentCycle(member, { tin: "nope", spray: "scorpio", spray2: "hercules" }), /Choose a hard cologne/);
  const picked = { tin: "moon-tea", spray: "hercules", spray2: "scorpio" };
  assert.deepEqual(await chooseForCurrentCycle(member, picked), picked);
  await assert.rejects(() => chooseForCurrentCycle(member, { tin: "wild-swim", spray: "scorpio", spray2: "scorpio" }), /already chose/);
  view = await memberView(member);
  assert.deepEqual(view.cycle?.choice, picked);
  assert.equal(view.cycle?.canChoose, false);

  // a second member who lets the window pass: the house chooses
  const s2 = paidSession("bronze");
  f.sessions[s2.id] = s2; f.invoices[s2.invoice] = paidInvoice(s2.invoice, s2.subscription);
  const late = await upsertMemberFromSession(f.stripe, s2.id);
  await pool.query("UPDATE member_cycles SET choose_by = now() - interval '1 hour' WHERE member_id = $1", [late.id]);
  await assert.rejects(() => chooseForCurrentCycle(late, { tin: "wild-swim", spray: "scorpio", spray2: "scorpio" }), /window .* closed/);
  const lateView = await memberView(late);
  assert.equal(lateView.cycle?.housePick, true);
  assert.equal(lateView.cycle?.canChoose, false);
  const admin = await listMembersForAdmin();
  assert.equal(admin.members.find(m => m.id === late.id)?.cycle?.housePick, true);
});

test("webhook events: invoice before checkout, duplicate invoices, renewals, cancellation", async () => {
  const f = fake();
  const s = paidSession("silver");
  f.sessions[s.id] = s; f.invoices[s.invoice] = paidInvoice(s.invoice, s.subscription, 8298);

  // the invoice arrives first: the member is found through the checkout that created the subscription
  await handleMembershipEvent(f.stripe, { type: "invoice.paid", data: { object: { id: s.invoice } } });
  assert.deepEqual(f.list[0], { subscription: s.subscription, limit: 1 });
  const member = (await pool.query("SELECT * FROM members WHERE stripe_subscription_id = $1", [s.subscription])).rows[0];
  assert.ok(member, "member created from the invoice event");
  await handleMembershipEvent(f.stripe, { type: "invoice.paid", data: { object: { id: s.invoice } } });
  await handleMembershipEvent(f.stripe, { type: "checkout.session.completed", data: { object: s } });
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM member_cycles WHERE member_id = $1", [member.id])).rows[0].n, 1);

  // next month's payment is a new cycle
  f.invoices["in_next"] = paidInvoice("in_next", s.subscription, 8298);
  await handleMembershipEvent(f.stripe, { type: "invoice.paid", data: { object: { id: "in_next" } } });
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM member_cycles WHERE member_id = $1", [member.id])).rows[0].n, 2);

  // unpaid / zero invoices record nothing, and other products' invoices are ignored
  f.invoices["in_zero"] = { ...paidInvoice("in_zero", s.subscription, 0) };
  await handleMembershipEvent(f.stripe, { type: "invoice.paid", data: { object: { id: "in_zero" } } });
  f.invoices["in_other"] = paidInvoice("in_other", "sub_not_ours", 5000);
  await handleMembershipEvent(f.stripe, { type: "invoice.paid", data: { object: { id: "in_other" } } });
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM member_cycles WHERE member_id = $1", [member.id])).rows[0].n, 2);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM members WHERE stripe_subscription_id = 'sub_not_ours'")).rows[0].n, 0);

  await handleMembershipEvent(f.stripe, { type: "customer.subscription.updated", data: { object: { id: s.subscription, status: "past_due", metadata: { kind: "membership" } } } });
  assert.equal((await pool.query("SELECT status FROM members WHERE id = $1", [member.id])).rows[0].status, "past_due");
  await handleMembershipEvent(f.stripe, { type: "customer.subscription.deleted", data: { object: { id: s.subscription, status: "canceled", metadata: { kind: "membership" } } } });
  const canceled = (await pool.query("SELECT status, canceled_at FROM members WHERE id = $1", [member.id])).rows[0];
  assert.equal(canceled.status, "canceled");
  assert.ok(canceled.canceled_at);
  const fresh = (await memberByToken(member.access_token))!; // routes re-read the member on every request
  assert.equal(fresh.status, "canceled");
  await assert.rejects(() => chooseForCurrentCycle(fresh, { spray: "scorpio", spray2: "scorpio", tin: "wild-swim" }), /canceled/);
  // events for subscriptions that are not memberships are ignored
  await handleMembershipEvent(f.stripe, { type: "customer.subscription.deleted", data: { object: { id: "sub_other", status: "canceled", metadata: {} } } });
});

test("seats: the plan fills up, a full plan refuses checkout, and canceling frees the seat", async () => {
  await pool.query("DELETE FROM member_cycles; DELETE FROM members;");
  const f = fake();
  const seats = memberPlan("bronze")!.seats;
  for (let i = 0; i < seats; i++)
    await pool.query(
      `INSERT INTO members (stripe_customer_id, stripe_subscription_id, plan, email, name, shipping, access_token)
       VALUES ($1, $2, 'bronze', $3, 'M', '{}'::jsonb, $4)`, [`cus_seat${i}`, `sub_seat${i}`, `seat${i}@example.com`, `tok_seat_${i}_${"x".repeat(20)}`]);
  const availability = await planAvailability();
  assert.equal(availability.find(a => a.id === "bronze")?.seatsLeft, 0);
  assert.equal(availability.find(a => a.id === "silver")?.seatsLeft, memberPlan("silver")!.seats);
  assert.equal(availability.find(a => a.id === "diamond")?.seatsLeft, 5);
  await assert.rejects(() => createMembershipCheckout(f.stripe, "bronze", true, "https://x.test"), (e: any) => e instanceof MembershipError && e.status === 409);
  assert.equal(f.created.length, 0, "no Stripe session is created for a full plan");
  await createMembershipCheckout(f.stripe, "silver", true, "https://x.test");
  await handleMembershipEvent(f.stripe, { type: "customer.subscription.deleted", data: { object: { id: "sub_seat0", metadata: { kind: "membership" } } } });
  assert.equal((await planAvailability()).find(a => a.id === "bronze")?.seatsLeft, 1);
});

test("monthly invoice payments are not shop orders: the shop webhook ignores them instead of failing", async () => {
  const intent = { id: "pi_invoice_1", status: "succeeded", currency: "usd", amount: 5299, amount_received: 5299, metadata: {} };
  const stripe: any = { paymentIntents: { retrieve: async () => intent } };
  await handlePaymentIntentNotification(stripe, "payment_intent.succeeded", "pi_invoice_1"); // resolves, does not throw
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM payment_orders WHERE payment_intent_id = 'pi_invoice_1'")).rows[0].n, 0);
});

test("checkout stays closed until the owner opens memberships", async () => {
  const f = fake();
  process.env.MEMBERSHIP_OPEN = "false";
  try {
    await assert.rejects(() => createMembershipCheckout(f.stripe, "bronze", true, "https://x.test"), (e: any) => e instanceof MembershipError && e.status === 503 && /opening soon/i.test(e.message));
    assert.equal(f.created.length, 0, "no Stripe session while closed");
    delete process.env.MEMBERSHIP_OPEN;
    await assert.rejects(() => createMembershipCheckout(f.stripe, "bronze", true, "https://x.test"), /opening soon/i);
  } finally { process.env.MEMBERSHIP_OPEN = "true"; }
});

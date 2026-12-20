import { strict as assert } from "node:assert";
import { before, beforeEach, test } from "node:test";
import { Pool } from "pg";
import { alertsConfigured, alertsDdl, sendNotice, sendPendingAlerts } from "./alerts";
import { ensureMemberTables } from "./members";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for alert tests");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const PROTON_10 = "84ac0000-0000-4000-8000-000000000802";
const NEUTRON_10 = "84ac0000-0000-4000-8000-000000000702";

before(async () => { await ensureMemberTables(); await pool.query(alertsDdl); });
beforeEach(async () => {
  await pool.query("DELETE FROM order_alerts; DELETE FROM member_cycles; DELETE FROM members; DELETE FROM payment_orders WHERE payment_intent_id LIKE 'pi_alert_%'");
});

function network(statuses: number[] = [200]) {
  const calls: { url: string; body: any; headers: any }[] = [];
  let i = 0;
  const fetchImpl = (async (url: any, init: any) => {
    calls.push({ url: String(url), body: JSON.parse(init.body), headers: init.headers });
    const status = statuses[Math.min(i++, statuses.length - 1)];
    return { ok: status >= 200 && status < 300, status } as Response;
  }) as typeof fetch;
  return { calls, fetchImpl };
}
const NTFY = { NTFY_TOPIC: "test-topic-abc", PUBLIC_URL: "https://shop.test" } as NodeJS.ProcessEnv;

async function addOrder(id: string, cents = 22500, items: any[] = [{ variantId: PROTON_10, quantity: 1 }, { variantId: NEUTRON_10, quantity: 2 }]) {
  await pool.query(
    `INSERT INTO payment_orders (payment_intent_id, amount_cents, currency, customer_email, customer_name, items, shipping)
     VALUES ($1, $2, 'usd', 'buyer@example.com', 'Buyer', $3::jsonb, $4::jsonb)`,
    [id, cents, JSON.stringify(items), JSON.stringify({ name: "Buyer", address: { line1: "1 Main St", city: "Chicago", state: "IL", postal_code: "60601" } })]);
}

test("nothing is configured: no network calls and nothing is marked as sent", async () => {
  await addOrder("pi_alert_none");
  const net = network();
  assert.equal(alertsConfigured({} as NodeJS.ProcessEnv), false);
  assert.equal(await sendPendingAlerts({ fetchImpl: net.fetchImpl, env: {} as NodeJS.ProcessEnv }), 0);
  assert.equal(net.calls.length, 0);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM order_alerts")).rows[0].n, 0);
});

test("a paid order sends one phone alert with the items, amount and address, and only once", async () => {
  await addOrder("pi_alert_1");
  const net = network();
  assert.equal(await sendPendingAlerts({ fetchImpl: net.fetchImpl, env: NTFY }), 1);
  assert.equal(net.calls.length, 1);
  const { url, body } = net.calls[0];
  assert.equal(url, "https://ntfy.sh");
  assert.equal(body.topic, "test-topic-abc");
  assert.equal(body.title, "New order $225.00");
  assert.match(body.message, /1 x PROTON \(10 mL\)/);
  assert.match(body.message, /2 x NEUTRON \(10 mL\)/);
  assert.match(body.message, /Ship to: Buyer, 1 Main St, Chicago IL 60601/);
  assert.match(body.message, /buyer@example\.com/);
  assert.equal(body.click, "https://shop.test/admin");
  assert.equal(await sendPendingAlerts({ fetchImpl: net.fetchImpl, env: NTFY }), 0);
  assert.equal(net.calls.length, 1, "the same order is never announced twice");
});

test("a failed send is retried next time, then not repeated", async () => {
  await addOrder("pi_alert_2");
  const net = network([500, 200]);
  assert.equal(await sendPendingAlerts({ fetchImpl: net.fetchImpl, env: NTFY }), 0);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM order_alerts")).rows[0].n, 0, "claim released after a failure");
  assert.equal(await sendPendingAlerts({ fetchImpl: net.fetchImpl, env: NTFY }), 1);
  assert.equal(await sendPendingAlerts({ fetchImpl: net.fetchImpl, env: NTFY }), 0);
  assert.equal(net.calls.length, 2);
});

test("a network error never throws; old orders are not announced; two simultaneous requests send once", async () => {
  await addOrder("pi_alert_3");
  const broken = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
  assert.equal(await sendPendingAlerts({ fetchImpl: broken, env: NTFY }), 0);
  await pool.query("DELETE FROM payment_orders WHERE payment_intent_id = 'pi_alert_3'");

  await addOrder("pi_alert_old");
  await pool.query("UPDATE payment_orders SET created_at = now() - interval '10 days' WHERE payment_intent_id = 'pi_alert_old'");
  const old = network();
  assert.equal(await sendPendingAlerts({ fetchImpl: old.fetchImpl, env: NTFY }), 0);
  assert.equal(old.calls.length, 0);

  await addOrder("pi_alert_race");
  const race = network();
  const results = await Promise.all([sendPendingAlerts({ fetchImpl: race.fetchImpl, env: NTFY }), sendPendingAlerts({ fetchImpl: race.fetchImpl, env: NTFY })]);
  assert.equal(results[0] + results[1], 1);
  assert.equal(race.calls.length, 1);
});

test("email channel: one Resend request to the owner, and either channel working counts as sent", async () => {
  const env = { RESEND_API_KEY: "re_test", ALERT_EMAIL: "owner@example.com", NTFY_TOPIC: "t" } as NodeJS.ProcessEnv;
  const net = network([500, 200]); // phone fails, email works
  assert.equal(await sendNotice({ title: "New order $10.00", message: "x" }, net.fetchImpl, env), true);
  const email = net.calls.find(c => c.url === "https://api.resend.com/emails")!;
  assert.deepEqual(email.body.to, ["owner@example.com"]);
  assert.equal(email.body.subject, "New order $10.00");
  assert.equal(email.headers.authorization, "Bearer re_test");
  assert.equal(await sendNotice({ title: "t", message: "m" }, network([500]).fetchImpl, env), false);
});

test("memberships: a new member and a renewal are announced differently", async () => {
  const member = (await pool.query(
    `INSERT INTO members (stripe_customer_id, stripe_subscription_id, plan, email, name, shipping, access_token)
     VALUES ('cus_a','sub_a','duo','m@example.com','Mia Member','{"name":"Mia Member","address":{"line1":"2 Oak St","city":"Chicago","state":"IL","postal_code":"60602"}}'::jsonb,'tok_alert_abcdefghijklmnopqrstuvwxyz') RETURNING id`)).rows[0];
  await pool.query(`INSERT INTO member_cycles (member_id, invoice_id, period, paid_at, choose_by, amount_cents) VALUES ($1, 'in_1', '2027-01', now() - interval '1 hour', now() + interval '7 days', 11000)`, [member.id]);
  const net = network();
  assert.equal(await sendPendingAlerts({ fetchImpl: net.fetchImpl, env: NTFY }), 1);
  assert.equal(net.calls[0].body.title, "New member: Mia Member $110.00");
  assert.match(net.calls[0].body.message, /Ship to: Mia Member, 2 Oak St, Chicago IL 60602/);
  await pool.query(`INSERT INTO member_cycles (member_id, invoice_id, period, paid_at, choose_by, amount_cents) VALUES ($1, 'in_2', '2027-02', now(), now() + interval '7 days', 11000)`, [member.id]);
  assert.equal(await sendPendingAlerts({ fetchImpl: net.fetchImpl, env: NTFY }), 1);
  assert.equal(net.calls[1].body.title, "Membership payment: Mia Member $110.00");
  assert.match(net.calls[1].body.message, /They choose by/);
});

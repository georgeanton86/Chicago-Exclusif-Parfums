import { Pool } from "pg";
import { storage } from "./storage";
import { choiceLabel, dollars, memberPlan } from "@shared/membership";

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });

/** Remembers which payments the owner has already been told about. Created on first use. */
export const alertsDdl = `CREATE TABLE IF NOT EXISTS order_alerts (
  kind text NOT NULL,
  ref text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, ref)
);`;

let ready: Promise<void> | undefined;
function ensureAlertsTable(): Promise<void> {
  ready ??= pool.query(alertsDdl).then(() => undefined, error => { ready = undefined; throw error; });
  return ready;
}

/** Only recent payments are announced, so turning alerts on never floods the phone with old orders. */
const RECENT_DAYS = 3;

type Fetch = typeof fetch;
export type Notice = { title: string; message: string };

export function alertsConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.NTFY_TOPIC || (env.RESEND_API_KEY && env.ALERT_EMAIL));
}

/** Sends one notice by every configured channel. Returns true if at least one channel accepted it. */
export async function sendNotice(notice: Notice, fetchImpl: Fetch = fetch, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const results: boolean[] = [];
  const timeout = () => AbortSignal.timeout(6000);
  const link = env.PUBLIC_URL ? `${env.PUBLIC_URL.replace(/\/$/, "")}/admin` : undefined;
  if (env.NTFY_TOPIC) {
    try {
      const response = await fetchImpl("https://ntfy.sh", {
        method: "POST", signal: timeout(), headers: { "content-type": "application/json" },
        body: JSON.stringify({ topic: env.NTFY_TOPIC, title: notice.title, message: notice.message, priority: 4, tags: ["moneybag"], ...(link ? { click: link } : {}) }),
      });
      results.push(response.ok);
    } catch (error) { console.error("Phone alert failed:", error); results.push(false); }
  }
  if (env.RESEND_API_KEY && env.ALERT_EMAIL) {
    try {
      const response = await fetchImpl("https://api.resend.com/emails", {
        method: "POST", signal: timeout(),
        headers: { "content-type": "application/json", authorization: `Bearer ${env.RESEND_API_KEY}` },
        body: JSON.stringify({ from: "G. Anton Parfums <onboarding@resend.dev>", to: [env.ALERT_EMAIL], subject: notice.title, text: link ? `${notice.message}\n\n${link}` : notice.message }),
      });
      results.push(response.ok);
    } catch (error) { console.error("Email alert failed:", error); results.push(false); }
  }
  return results.some(Boolean);
}

function shippingLines(shipping: any): string {
  const a = shipping?.address ?? {};
  return [shipping?.name, a.line1, a.line2, [a.city, a.state, a.postal_code].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

async function orderNotice(row: any): Promise<Notice> {
  const items: { variantId: string; quantity: number }[] = Array.isArray(row.items) ? row.items : [];
  const lines: string[] = [];
  for (const item of items) {
    const variant = await storage.getProductVariant(item.variantId);
    const product = variant ? await storage.getProduct(variant.productId) : undefined;
    lines.push(`${item.quantity} x ${product?.name ?? "Item"}${variant ? ` (${variant.size})` : ""}`);
  }
  return {
    title: `New order ${dollars(Number(row.amount_cents))}`,
    message: [lines.join("\n"), `Ship to: ${shippingLines(row.shipping)}`, row.customer_email].filter(Boolean).join("\n"),
  };
}

function cycleNotice(row: any): Notice {
  const plan = memberPlan(row.plan);
  const first = Number(row.cycle_number) === 1;
  return {
    title: `${first ? "New member" : "Membership payment"}: ${row.name} ${dollars(Number(row.amount_cents))}`,
    message: [
      `${plan?.name ?? row.plan} - ${row.period}`,
      first ? `Ship to: ${shippingLines(row.shipping)}` : `They choose by ${new Date(row.choose_by).toLocaleDateString("en-US")}`,
      row.choice ? choiceLabel(row.choice) : "",
      row.email,
    ].filter(Boolean).join("\n"),
  };
}

/**
 * Tells the owner about every recent payment they have not been told about yet. Safe to call as often
 * as you like: each payment is announced once, and one that fails to send is tried again next time.
 * Never throws, so it can never get in the way of recording an order.
 */
export async function sendPendingAlerts(opts: { fetchImpl?: Fetch; env?: NodeJS.ProcessEnv } = {}): Promise<number> {
  const env = opts.env ?? process.env;
  if (!alertsConfigured(env)) return 0;
  let sent = 0;
  try {
    await ensureAlertsTable();
    const orders = (await pool.query(
      `SELECT po.* FROM payment_orders po
       WHERE po.created_at > now() - ($1 || ' days')::interval
         AND NOT EXISTS (SELECT 1 FROM order_alerts a WHERE a.kind = 'order' AND a.ref = po.payment_intent_id)
       ORDER BY po.created_at LIMIT 20`, [String(RECENT_DAYS)])).rows;
    const cycles = (await pool.query(
      `SELECT c.*, m.name, m.email, m.plan, m.shipping,
              (SELECT COUNT(*) FROM member_cycles x WHERE x.member_id = c.member_id AND x.paid_at <= c.paid_at)::int AS cycle_number
       FROM member_cycles c JOIN members m ON m.id = c.member_id
       WHERE c.paid_at > now() - ($1 || ' days')::interval
         AND NOT EXISTS (SELECT 1 FROM order_alerts a WHERE a.kind = 'cycle' AND a.ref = c.invoice_id)
       ORDER BY c.paid_at LIMIT 20`, [String(RECENT_DAYS)]).catch(() => ({ rows: [] as any[] }))).rows;
    const queue = [
      ...orders.map(row => ({ kind: "order", ref: row.payment_intent_id as string, build: () => orderNotice(row) })),
      ...cycles.map(row => ({ kind: "cycle", ref: row.invoice_id as string, build: async () => cycleNotice(row) })),
    ];
    for (const entry of queue) {
      // Claim first, so two requests at the same moment cannot both send it.
      const claim = await pool.query(`INSERT INTO order_alerts (kind, ref) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING ref`, [entry.kind, entry.ref]);
      if (claim.rowCount !== 1) continue;
      let ok = false;
      try { ok = await sendNotice(await entry.build(), opts.fetchImpl, env); } catch (error) { console.error("Alert failed:", error); }
      if (ok) sent += 1;
      else await pool.query(`DELETE FROM order_alerts WHERE kind = $1 AND ref = $2`, [entry.kind, entry.ref]).catch(() => undefined);
    }
  } catch (error) {
    console.error("Could not send alerts:", error);
  }
  return sent;
}

/** For request handlers: send alerts but never wait more than a few seconds. */
export async function sendPendingAlertsQuickly(): Promise<void> {
  if (!alertsConfigured()) return;
  await Promise.race([sendPendingAlerts(), new Promise<void>(resolve => setTimeout(resolve, 8000))]);
}

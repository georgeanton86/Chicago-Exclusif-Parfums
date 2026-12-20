import { Pool, type PoolClient } from "pg";
import type Stripe from "stripe";
import { storage } from "./storage";
import { chicagoSetDiscountCents, countChicagoSets, isChicagoVariant } from "@shared/chicago";
import { cartPricing, minimumCardChargeCents } from "@shared/promotions";
import { availableVariant, isPreorderVariant, poolDemand, poolLabel, poolRemaining, preorderTerms, preorderTermsVersion } from "@shared/rvltn";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for orders");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export type CartLine = { variantId: string; quantity: number; fulfillment?: "backorder" };
const chicagoLock = 54182025;

export class CheckoutConflict extends Error {}

async function withChicagoLock<T>(action: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [chicagoLock]);
    const result = await action(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function quantities(query: Pool | PoolClient, includePending: boolean, checkoutKey?: string): Promise<Map<string, number>> {
  const result = await query.query(
    `SELECT variant_id, SUM(quantity)::integer AS sold FROM (
       SELECT line->>'variantId' AS variant_id, (line->>'quantity')::integer AS quantity
       FROM payment_orders, LATERAL jsonb_array_elements(items) AS line
       ${includePending ? `UNION ALL
       SELECT line->>'variantId', (line->>'quantity')::integer
       FROM chicago_reservations, LATERAL jsonb_array_elements(items) AS line
        WHERE status = 'pending' ${checkoutKey ? "AND NOT (checkout_key IS NOT DISTINCT FROM $1 AND expires_at > now())" : ""}` : ""}
     ) AS stock GROUP BY variant_id`,
    checkoutKey ? [checkoutKey] : [],
  );
  return new Map(result.rows.map(row => [row.variant_id, row.sold]));
}

/** Paid orders, newest first, for the private orders page. */
export async function listPaidOrders(limit = 500) {
  const result = await pool.query(
    `SELECT id, payment_intent_id, amount_cents, currency, customer_email, customer_name, items, shipping, created_at
     FROM payment_orders ORDER BY created_at DESC LIMIT $1`, [limit]);
  return result.rows;
}

export async function getPaidQuantities(): Promise<Map<string, number>> {
  return quantities(pool, false);
}

export async function getUnavailableQuantities(checkoutKey?: string): Promise<Map<string, number>> {
  return quantities(pool, true, checkoutKey);
}

export async function reserveChicago(items: CartLine[], stripe: Stripe): Promise<string | undefined> {
  const decants = items.filter(item => isChicagoVariant(item.variantId));
  if (!decants.length) return undefined;
  // Never discard an expired hold without first establishing that Stripe
  // cannot still capture its payment.
  await reconcileExpiredReservations(stripe);
  return withChicagoLock(async client => {
    const unavailable = await quantities(client, true);
    await priceCart(items, undefined, unavailable);
    const result = await client.query(
      `INSERT INTO chicago_reservations (items, expires_at)
       VALUES ($1::jsonb, now() + interval '30 minutes') RETURNING id`,
      [JSON.stringify(decants)],
    );
    return result.rows[0].id as string;
  });
}

// A checkout key identifies one purchase attempt, not a cart. The global
// inventory lock also serializes two tabs using that same key.
export async function reserveChicagoCheckout(
  items: CartLine[], promoCode: string | undefined, stripe: Stripe, checkoutKey: string, requestHash: string,
): Promise<{ reservationId: string; amount: number }> {
  await reconcileExpiredReservations(stripe);
  return withChicagoLock(async client => {
    const existing = await client.query(
      `SELECT id, request_hash, amount_cents, status, expires_at
       FROM chicago_reservations WHERE checkout_key = $1`, [checkoutKey],
    );
    if (existing.rowCount) {
      const row = existing.rows[0];
      if (row.request_hash !== requestHash)
        throw new CheckoutConflict("Checkout details changed. Start a new checkout.");
      if (row.status !== "pending" || new Date(row.expires_at).getTime() <= Date.now())
        throw new CheckoutConflict("This checkout has expired or completed. Start a new checkout.");
      return { reservationId: row.id, amount: row.amount_cents };
    }
    const unavailable = await quantities(client, true);
    const amount = await priceCart(items, promoCode, unavailable);
    const decants = items.filter(item => isChicagoVariant(item.variantId));
    const result = await client.query(
      `INSERT INTO chicago_reservations (items, expires_at, checkout_key, request_hash, amount_cents)
       VALUES ($1::jsonb, now() + interval '30 minutes', $2, $3, $4) RETURNING id`,
      [JSON.stringify(decants), checkoutKey, requestHash, amount],
    );
    return { reservationId: result.rows[0].id as string, amount };
  });
}

export async function getOrCreateChicagoIntent(
  reservationId: string, stripe: Stripe, params: Stripe.PaymentIntentCreateParams,
): Promise<Stripe.PaymentIntent> {
  return withChicagoLock(async client => {
    const result = await client.query(
      `SELECT payment_intent_id, status, expires_at FROM chicago_reservations WHERE id = $1`,
      [reservationId],
    );
    const row = result.rows[0];
    if (!row || row.status !== "pending" || new Date(row.expires_at).getTime() <= Date.now())
      throw new CheckoutConflict("This checkout has expired or completed. Start a new checkout.");
    // Stripe's key recovers an intent if the process died after creation but
    // before the ID could be attached to the reservation.
    const intent = row.payment_intent_id
      ? await stripe.paymentIntents.retrieve(row.payment_intent_id)
      : await stripe.paymentIntents.create(params, { idempotencyKey: reservationId });
    if (!["requires_payment_method", "requires_confirmation", "requires_action"].includes(intent.status) ||
        !intent.client_secret)
      throw new CheckoutConflict("This payment is already underway. Check its status before starting another.");
    if (!row.payment_intent_id) {
      await client.query(
        `UPDATE chicago_reservations SET payment_intent_id = $2 WHERE id = $1 AND status = 'pending'`,
        [reservationId, intent.id],
      );
    }
    return intent;
  });
}

export async function attachChicagoIntent(reservationId: string, intentId: string) {
  const result = await pool.query(
    `UPDATE chicago_reservations SET payment_intent_id = $2
     WHERE id = $1 AND status = 'pending' AND payment_intent_id IS NULL RETURNING id`,
    [reservationId, intentId],
  );
  if (!result.rowCount) throw new Error("Reservation is no longer available");
}

export async function releaseUnattachedChicago(reservationId: string) {
  await pool.query(
    `UPDATE chicago_reservations SET status = 'released'
     WHERE id = $1 AND status = 'pending' AND payment_intent_id IS NULL`,
    [reservationId],
  );
}

export async function reconcileExpiredReservations(stripe: Stripe) {
  await withChicagoLock(async client => {
    const expired = await client.query(
      `SELECT id, payment_intent_id FROM chicago_reservations
       WHERE status = 'pending' AND expires_at <= now() ORDER BY created_at`,
    );
    for (const row of expired.rows) {
      if (!row.payment_intent_id) {
        await client.query("UPDATE chicago_reservations SET status = 'released' WHERE id = $1", [row.id]);
        continue;
      }
      try {
        await reconcileIntentLocked(client, stripe, row.payment_intent_id, true);
      } catch (error) {
        // A Stripe outage or an uncancelable processing payment must keep its
        // stock held, rather than risking a second buyer paying for it.
        console.error("Could not reconcile expired reservation:", row.id, error);
      }
    }
  });
}

async function reconcileIntentLocked(client: PoolClient, stripe: Stripe, intentId: string, cancel: boolean) {
  let intent = await stripe.paymentIntents.retrieve(intentId);
  if (intent.status === "succeeded") {
    await recordPaidOrderLocked(client, intent);
  } else if (intent.status === "canceled") {
    await client.query(
      `UPDATE chicago_reservations SET status = 'released'
       WHERE payment_intent_id = $1 AND status = 'pending'`, [intentId],
    );
  } else if (cancel) {
    // A successful cancellation is the point at which the hold becomes safe
    // to release. If Stripe rejects it, keep the hold for a later retry.
    try {
      intent = await stripe.paymentIntents.cancel(intentId);
    } catch (error) {
      intent = await stripe.paymentIntents.retrieve(intentId);
      if (intent.status !== "succeeded" && intent.status !== "canceled") throw error;
    }
    if (intent.status === "succeeded") await recordPaidOrderLocked(client, intent);
    else if (intent.status === "canceled")
      await client.query(
        `UPDATE chicago_reservations SET status = 'released'
         WHERE payment_intent_id = $1 AND status = 'pending'`, [intentId],
      );
  }
}

export async function reconcileChicagoIntent(stripe: Stripe, intentId: string, cancel = false) {
  await withChicagoLock(client => reconcileIntentLocked(client, stripe, intentId, cancel));
}

export async function handlePaymentIntentNotification(
  stripe: Stripe, type: string, intentId: string,
) {
  if (!["payment_intent.succeeded", "payment_intent.canceled", "payment_intent.payment_failed"].includes(type))
    return;
  // Events can be duplicated or delivered after a later transition. Stripe's
  // current state, not the event's embedded snapshot, decides what happens.
  const intent = await stripe.paymentIntents.retrieve(intentId);
  // Payments we did not create as a shop order (for example monthly membership invoices) carry no
  // order details. They are handled by the membership code, so skip them instead of failing and
  // making Stripe retry the webhook for days.
  if (!intent.metadata?.items && !intent.metadata?.chicagoReservationId) return;
  if (intent.status === "succeeded") await recordPaidOrder(intent);
  else if (intent.metadata.chicagoReservationId)
    await reconcileChicagoIntent(stripe, intent.id, type === "payment_intent.payment_failed");
}

export async function priceCart(items: CartLine[], promoCode?: string, unavailable?: Map<string, number>) {
  let subtotalCents = 0;
  const paid = unavailable ?? await getUnavailableQuantities();
  const requestedMl = new Map<string, number>();
  for (const item of items)
    for (const [key, ml] of poolDemand(item.variantId)) requestedMl.set(key, (requestedMl.get(key) ?? 0) + ml * item.quantity);
  for (const [key, ml] of Array.from(requestedMl))
    if (ml > poolRemaining(key, paid)) throw new Error(`Insufficient inventory: ${poolLabel(key)} sizes share the remaining fragrance volume`);
  for (const item of items) {
    const variant = await storage.getProductVariant(item.variantId);
    if (!variant || !variant.isActive) throw new Error("An item is no longer available");
    if (availableVariant(variant, paid).remainingInventory < item.quantity)
      throw new Error("Insufficient inventory");
    subtotalCents += Math.round(Number(variant.price) * 100) * item.quantity;
  }
  const setDiscountCents = countChicagoSets(items) * chicagoSetDiscountCents;
  const { totalCents } = cartPricing(subtotalCents, setDiscountCents, promoCode);
  if (totalCents < minimumCardChargeCents) {
    throw new CheckoutConflict("The discounted total is below Stripe's $0.50 minimum. Add an item or remove a promo code.");
  }
  return totalCents;
}

export async function recordPaidOrder(intent: Stripe.PaymentIntent) {
  return withChicagoLock(client => recordPaidOrderLocked(client, intent));
}

async function recordPaidOrderLocked(client: PoolClient, intent: Stripe.PaymentIntent) {
  if (intent.status !== "succeeded" || intent.currency !== "usd" ||
      intent.amount_received !== intent.amount || intent.amount <= 0) {
    throw new Error("Payment has not been captured in full");
  }
  const items = JSON.parse(intent.metadata.items || "null") as CartLine[] | null;
  const email = intent.receipt_email;
  const shipping = intent.shipping;
  if (!items || !Array.isArray(items) || !items.length || !email || !shipping?.name ||
      !shipping.address?.line1 || !shipping.address?.city ||
      !shipping.address?.postal_code || !shipping.address?.country ||
       intent.metadata.policyAcknowledged !== "true" ||
       (items.some(item => isChicagoVariant(item.variantId)) && intent.metadata.decantAcknowledged !== "true")) {
    throw new Error("Payment is missing order details");
  }
  const hasPreorder = items.some(item => item.fulfillment === "backorder");
  if (hasPreorder && (intent.metadata.preorderAcknowledged !== "true" || intent.metadata.preorderTermsVersion !== preorderTermsVersion))
    throw new Error("Payment is missing preorder consent");
  if (items.some(item => isChicagoVariant(item.variantId))) {
    const reservation = await client.query(
      `SELECT items, status, payment_intent_id FROM chicago_reservations WHERE id = $1`,
      [intent.metadata.chicagoReservationId ?? ""],
    );
    const row = reservation.rows[0];
    const decants = items.filter(item => isChicagoVariant(item.variantId));
    const reserved = row?.items as CartLine[] | undefined;
    if (!row || row.payment_intent_id !== intent.id ||
        !["pending", "committed"].includes(row.status) ||
        !Array.isArray(reserved) || reserved.length !== decants.length ||
        !decants.every((item, index) =>
          reserved[index]?.variantId === item.variantId && reserved[index]?.quantity === item.quantity))
      throw new Error("Payment has no matching inventory reservation");
    await client.query(
      `UPDATE chicago_reservations SET status = 'committed'
       WHERE id = $1 AND status = 'pending'`, [intent.metadata.chicagoReservationId],
    );
  }
  // Stripe metadata is written by our server when creating the intent.
  // Store the original charged cart and amount, not a new client-supplied cart.
  const result = await client.query(
    `INSERT INTO payment_orders
       (payment_intent_id, amount_cents, currency, customer_email, customer_name, items, shipping)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
     ON CONFLICT (payment_intent_id) DO UPDATE SET payment_intent_id = EXCLUDED.payment_intent_id
     RETURNING id, amount_cents, customer_email, customer_name`,
    [intent.id, intent.amount_received, intent.currency, email, shipping.name,
      JSON.stringify(items.map(item => item.fulfillment === "backorder" ? {
        ...item, fulfillment: "backorder", payment: "paid-in-full",
        preorderTermsVersion: intent.metadata.preorderTermsVersion, preorderTerms,
        preorderAcknowledged: true,
      } : item)), JSON.stringify(shipping)],
  );
  return result.rows[0] as { id: string; amount_cents: number; customer_email: string; customer_name: string };
}
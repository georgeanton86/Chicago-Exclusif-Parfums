import type { IncomingMessage, ServerResponse } from "http";
import { getStripeClient } from "../server/stripeClient";
import { reconcileExpiredReservations } from "../server/payments";
import { sendPendingAlertsQuickly } from "../server/alerts";

// Backstop for the in-process timer used elsewhere: release expired checkout holds.
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.authorization !== `Bearer ${secret}`) {
    res.statusCode = 401;
    return res.end("Unauthorized");
  }
  await reconcileExpiredReservations(await getStripeClient());
  await sendPendingAlertsQuickly(); // a daily safety net for any alert that did not send
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ ok: true }));
}

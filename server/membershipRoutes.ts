import type { Express, Request, Response } from "express";
import { z } from "zod";
import { getStripeClient } from "./stripeClient";
import { sendPendingAlertsQuickly } from "./alerts";
import {
  MembershipError, billingPortalUrl, chooseForCurrentCycle, createMembershipCheckout, memberByToken,
  memberView, membershipOpen, planAvailability, upsertMemberFromSession,
} from "./members";

function baseUrl(req: Request): string {
  return (process.env.PUBLIC_URL ?? `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
}

function fail(res: Response, error: unknown) {
  if (error instanceof MembershipError) return res.status(error.status).json({ message: error.message });
  console.error("Membership request failed:", error);
  return res.status(500).json({ message: "Something went wrong. Please try again." });
}

export function registerMembershipRoutes(app: Express) {
  app.get("/api/membership/plans", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try { res.json({ open: membershipOpen(), plans: await planAvailability() }); } catch (error) { fail(res, error); }
  });

  app.post("/api/membership/checkout", async (req, res) => {
    const parsed = z.object({ plan: z.string().max(20), acknowledged: z.boolean() }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid request." });
    try {
      res.json({ url: await createMembershipCheckout(await getStripeClient(), parsed.data.plan, parsed.data.acknowledged, baseUrl(req)) });
    } catch (error) { fail(res, error); }
  });

  // The page Stripe sends the customer back to. It confirms the payment with Stripe and returns the private member link.
  app.get("/api/membership/session/:id", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!/^cs_[A-Za-z0-9_]{10,200}$/.test(req.params.id)) return res.status(400).json({ message: "Invalid session." });
    try {
      const member = await upsertMemberFromSession(await getStripeClient(), req.params.id);
      await sendPendingAlertsQuickly();
      res.json({ token: member.access_token, plan: member.plan });
    } catch (error) { fail(res, error); }
  });

  app.get("/api/member/:token", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const member = await memberByToken(req.params.token);
      if (!member) return res.status(404).json({ message: "Member link not found." });
      res.json(await memberView(member));
    } catch (error) { fail(res, error); }
  });

  app.post("/api/member/:token/choice", async (req, res) => {
    try {
      const member = await memberByToken(req.params.token);
      if (!member) return res.status(404).json({ message: "Member link not found." });
      await chooseForCurrentCycle(member, req.body?.choice);
      res.json(await memberView(member));
    } catch (error) { fail(res, error); }
  });

  app.post("/api/member/:token/portal", async (req, res) => {
    try {
      const member = await memberByToken(req.params.token);
      if (!member) return res.status(404).json({ message: "Member link not found." });
      try {
        res.json({ url: await billingPortalUrl(await getStripeClient(), member, baseUrl(req)) });
      } catch (error) {
        console.error("Billing portal failed:", error);
        res.status(503).json({ message: "Billing management is not available yet. Please contact us to change or cancel." });
      }
    } catch (error) { fail(res, error); }
  });
}

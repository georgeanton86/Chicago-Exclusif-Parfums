import type { Express, Request, Response } from "express";
import { clearHiddenCodes, registerHiddenCode } from "@shared/promotions";

/** Reads ACCESS_CODES, for example "HYBRIDZ:50" or "HYBRIDZ:50,FRIENDS:30". Bad entries are ignored. */
export function parseAccessCodes(raw: string | undefined): Map<string, number> {
  const codes = new Map<string, number>();
  for (const part of (raw ?? "").split(",")) {
    const [name, percent] = part.split(":").map(piece => piece.trim());
    const value = Number(percent);
    if (/^[A-Za-z0-9]{3,30}$/.test(name ?? "") && Number.isInteger(value) && value >= 1 && value <= 90) codes.set(name.toUpperCase(), value);
  }
  return codes;
}

let loaded = new Map<string, number>();
/** Makes the configured codes valid at checkout on the server. Call again after the settings change. */
export function loadAccessCodes(env: NodeJS.ProcessEnv = process.env) {
  clearHiddenCodes();
  loaded = parseAccessCodes(env.ACCESS_CODES);
  Array.from(loaded).forEach(([code, percent]) => registerHiddenCode(code, percent));
  return loaded;
}
loadAccessCodes();

/** Looks a typed code up. Returns null when it is wrong or when no codes are configured. */
export function checkAccessCode(input: unknown): { code: string; percent: number } | null {
  if (typeof input !== "string") return null;
  const code = input.trim().toUpperCase();
  const percent = loaded.get(code);
  return percent ? { code, percent } : null;
}

const failures = new Map<string, { count: number; first: number }>();
export function accessThrottled(ip: string, now = Date.now()): boolean {
  const entry = failures.get(ip);
  if (!entry) return false;
  if (now - entry.first > 15 * 60_000) { failures.delete(ip); return false; }
  return entry.count >= 8;
}
export function noteAccessFailure(ip: string, now = Date.now()) {
  const entry = failures.get(ip);
  if (!entry || now - entry.first > 15 * 60_000) failures.set(ip, { count: 1, first: now });
  else entry.count += 1;
}

export function registerAccessRoutes(app: Express) {
  app.post("/api/access/verify", async (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store");
    const ip = req.ip || "unknown";
    if (accessThrottled(ip)) return res.status(429).json({ message: "Too many tries. Please wait a few minutes." });
    const match = checkAccessCode(req.body?.code);
    if (!match) {
      noteAccessFailure(ip);
      await new Promise(resolve => setTimeout(resolve, 500));
      return res.status(401).json({ message: "That code isn’t valid." });
    }
    res.json({ ok: true, code: match.code, percent: match.percent });
  });
}

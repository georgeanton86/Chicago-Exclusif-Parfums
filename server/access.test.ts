import { strict as assert } from "node:assert";
import { test } from "node:test";
import { accessThrottled, checkAccessCode, loadAccessCodes, noteAccessFailure, parseAccessCodes } from "./access";
import { cartPricing, clearHiddenCodes, parsePromoCodes } from "../shared/promotions";
import { priceCart } from "./payments";
import { hardColognes, rvltnVariants } from "../shared/rvltn";

test("ACCESS_CODES is parsed safely: bad entries and out-of-range percentages are ignored", () => {
  assert.deepEqual([...parseAccessCodes("HYBRIDZ:50, friends:30")], [["HYBRIDZ", 50], ["FRIENDS", 30]]);
  assert.equal(parseAccessCodes(undefined).size, 0);
  assert.equal(parseAccessCodes("A:50,HYBRIDZ:0,HYBRIDZ:95,HYBRIDZ:x,HYB RIDZ:50,:50").size, 0);
});

test("nothing is accepted until ACCESS_CODES is set; then the typed code is matched case-insensitively", () => {
  loadAccessCodes({} as NodeJS.ProcessEnv);
  assert.equal(checkAccessCode("hybridz"), null);
  assert.throws(() => parsePromoCodes("HYBRIDZ"), /invalid/);
  loadAccessCodes({ ACCESS_CODES: "HYBRIDZ:50" } as NodeJS.ProcessEnv);
  assert.deepEqual(checkAccessCode("  hybridz "), { code: "HYBRIDZ", percent: 50 });
  assert.equal(checkAccessCode("hybrid"), null);
  assert.equal(checkAccessCode(undefined), null);
  assert.equal(checkAccessCode({ code: "HYBRIDZ" }), null);
  assert.equal(cartPricing(6000, 0, "hybridz").discountPercent, 50);
});

test("the server really charges half price with the private code, and a wrong code is refused", async () => {
  loadAccessCodes({ ACCESS_CODES: "HYBRIDZ:50" } as NodeJS.ProcessEnv);
  const tin30 = rvltnVariants.find(v => v.productId === hardColognes[0].productId && v.size === "30 g")!;
  const tin10 = rvltnVariants.find(v => v.productId === hardColognes[0].productId && v.size === "10 g")!;
  assert.equal(await priceCart([{ variantId: tin30.id, quantity: 1 }], undefined, new Map()), 6000);
  assert.equal(await priceCart([{ variantId: tin30.id, quantity: 1 }], "HYBRIDZ", new Map()), 3000);
  assert.equal(await priceCart([{ variantId: tin10.id, quantity: 1 }], "hybridz", new Map()), 1500 + 899);
  await assert.rejects(() => priceCart([{ variantId: tin30.id, quantity: 1 }], "HYBRIDX", new Map()), /invalid/);
  loadAccessCodes({} as NodeJS.ProcessEnv);
  await assert.rejects(() => priceCart([{ variantId: tin30.id, quantity: 1 }], "HYBRIDZ", new Map()), /invalid/);
  clearHiddenCodes();
});

test("repeated wrong guesses from one address are throttled, and it resets after 15 minutes", () => {
  const ip = "203.0.113.9", t0 = 1_000_000;
  for (let i = 0; i < 7; i++) noteAccessFailure(ip, t0 + i);
  assert.equal(accessThrottled(ip, t0 + 10), false);
  noteAccessFailure(ip, t0 + 11);
  assert.equal(accessThrottled(ip, t0 + 12), true);
  assert.equal(accessThrottled("198.51.100.1", t0), false);
  assert.equal(accessThrottled(ip, t0 + 16 * 60_000), false);
});

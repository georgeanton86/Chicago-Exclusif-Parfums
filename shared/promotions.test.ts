import { strict as assert } from "node:assert";
import { test } from "node:test";
import { cartPricing, parsePromoCodes } from "./promotions";

test("retired trial codes are rejected alone and in combinations", () => {
  for (const code of ["99OFF", "freeship", " freeship + 99off, FREESHIP ", "WELCOME10 FREESHIP", "99OFF WELCOME10"]) {
    assert.throws(() => parsePromoCodes(code), /invalid or no longer available/);
    assert.throws(() => cartPricing(5999, 0, code), /invalid or no longer available/);
  }
});

test("remaining code is case insensitive and deduplicated; set savings remain", () => {
  assert.deepEqual(parsePromoCodes(" welcome10 + WELCOME10 "), ["WELCOME10"]);
  assert.equal(cartPricing(17997, 2997).totalCents, 15000);
  assert.equal(cartPricing(17997, 2997, "WELCOME10").totalCents, 13500);
});

test("welcome discount and strict shipping threshold remain unchanged", () => {
  assert.equal(cartPricing(5000, 0).shippingCents, 899);
  assert.equal(cartPricing(5001, 0).shippingCents, 0);
  assert.equal(cartPricing(750, 0, "WELCOME10").totalCents, 1574);
});

test("unknown promos fail explicitly", () => {
  assert.throws(() => parsePromoCodes("80OFF"), /invalid/);
  assert.throws(() => cartPricing(5999, 0, "NOPE"), /invalid/);
});

test("10OFFNOW takes 10% off, is case insensitive, and cannot stack with another percentage code", () => {
  assert.deepEqual(parsePromoCodes(" 10offnow "), ["10OFFNOW"]);
  assert.equal(cartPricing(10000, 0, "10OFFNOW").discountCents, 1000);
  assert.equal(cartPricing(10000, 0, "10OFFNOW").totalCents, 9000);
  assert.equal(cartPricing(4000, 0, "10OFFNOW").totalCents, 3600 + 899);
  assert.throws(() => parsePromoCodes("WELCOME10 10OFFNOW"), /only one percentage/);
});

test("25ORION takes 25% off, is case insensitive, and cannot stack with another percentage code", () => {
  assert.deepEqual(parsePromoCodes(" 25orion "), ["25ORION"]);
  assert.equal(cartPricing(10000, 0, "25ORION").discountCents, 2500);
  assert.equal(cartPricing(10000, 0, "25ORION").totalCents, 7500);
  assert.equal(cartPricing(4000, 0, "25ORION").totalCents, 3000 + 899);
  assert.throws(() => parsePromoCodes("25ORION 10OFFNOW"), /only one percentage/);
});

test("private access codes: rejected until registered, then 50% off; cannot stack; bounds enforced", async () => {
  const { registerHiddenCode, clearHiddenCodes } = await import("./promotions");
  clearHiddenCodes();
  assert.throws(() => parsePromoCodes("HYBRIDZ"), /invalid/);
  registerHiddenCode("hybridz", 50);
  assert.deepEqual(parsePromoCodes(" hybridz "), ["HYBRIDZ"]);
  assert.equal(cartPricing(6000, 0, "HYBRIDZ").discountCents, 3000);
  assert.equal(cartPricing(6000, 0, "HYBRIDZ").totalCents, 3000, "free shipping is decided by the price before the discount");
  assert.equal(cartPricing(3000, 0, "HYBRIDZ").totalCents, 1500 + 899);
  assert.throws(() => parsePromoCodes("HYBRIDZ 25ORION"), /only one percentage/);
  registerHiddenCode("TOOBIG", 95); registerHiddenCode("ZERO", 0);
  assert.throws(() => parsePromoCodes("TOOBIG"), /invalid/);
  assert.throws(() => parsePromoCodes("ZERO"), /invalid/);
  clearHiddenCodes();
  assert.throws(() => parsePromoCodes("HYBRIDZ"), /invalid/);
});

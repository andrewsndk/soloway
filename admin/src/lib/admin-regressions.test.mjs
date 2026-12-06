import assert from "node:assert/strict";
import test from "node:test";
import { calendarCoverage, clearedBookingSubscription, splitBookingSource, subscriptionAppliesOn } from "./booking-draft.ts";
import { fetchAllRows } from "./all-rows.ts";

test("booking defaults preserve the client card's source details", () => {
  assert.deepEqual(splitBookingSource("Інше", "Картка клієнта"), { source: "Інше", source_detail: "Картка клієнта" });
  assert.deepEqual(splitBookingSource("Інше: рекомендація: сусіди", "wrong"), { source: "Інше", source_detail: "рекомендація: сусіди" });
  assert.deepEqual(splitBookingSource("Telegram", "wrong"), { source: "Telegram", source_detail: "" });
});

test("clearing a client clears the previous package and its payment", () => {
  assert.deepEqual(clearedBookingSubscription, { subscription_id: null, subscription_plan: "", amount: "0", amount_override: false, payment_status: "не оплачено" });
});

test("a scheduled subscription never covers dates before start or on expiry", () => {
  const s = { status: "active", starts_at: "2026-12-06T22:00:00Z", expires_at: "2027-01-05T22:00:00Z" };
  assert.equal(subscriptionAppliesOn(s, "2026-12-06"), false);
  assert.equal(subscriptionAppliesOn(s, "2026-12-07"), true);
  assert.equal(subscriptionAppliesOn(s, "2027-01-06"), false);
  assert.equal(subscriptionAppliesOn({ ...s, status: "pending" }, "2026-12-06"), true);
});

test("pagination loads all 1,201 bookings and surfaces errors rather than partial history", async () => {
  const ids = Array.from({ length: 1201 }, (_, i) => i);
  const ranges = [];
  const all = await fetchAllRows(async (from, to) => { ranges.push([from, to]); return { data: ids.slice(from, to + 1), error: null }; });
  assert.deepEqual(all, ids);
  assert.deepEqual(ranges, [[0, 499], [500, 999], [1000, 1499]]);
  await assert.rejects(() => fetchAllRows(async (from) => from ? { data: null, error: new Error("Page failed") } : { data: ids.slice(0, 500), error: null }), /Page failed/);
});

test("calendar distinguishes paid later, pending, expired and remaining visits without changing package rules", () => {
  const active = {
    status: "active", starts_at: "2026-12-06T22:00:00Z", expires_at: "2027-01-05T22:00:00Z",
    paid_at: "2026-12-01T10:00:00Z", visits_limit: 8, visits_used: 4,
  };
  assert.deepEqual(calendarCoverage(active, "2026-12-06"), { kind: "future", startsOn: "2026-12-07", paid: true });
  assert.deepEqual(calendarCoverage(active, "2026-12-07"), { kind: "covered", remaining: 4 });
  assert.deepEqual(calendarCoverage(active, "2027-01-06"), { kind: "outside" });
  assert.deepEqual(calendarCoverage({ ...active, visits_used: 8 }, "2026-12-07"), { kind: "exhausted" });
  assert.deepEqual(calendarCoverage({ ...active, visits_limit: null }, "2026-12-07"), { kind: "covered", remaining: null });
  assert.deepEqual(calendarCoverage({ ...active, status: "pending", starts_at: null }, "2026-12-07"), { kind: "pending", startsOn: null, paid: true });
  assert.equal(calendarCoverage(active, ""), null);
});

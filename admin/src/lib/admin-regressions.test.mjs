import assert from "node:assert/strict";
import test from "node:test";
import { businessDate, businessDateTime, businessTime, addCalendarDays, endOfBusinessMonth, startOfBusinessWeek } from "./business-calendar.ts";
import { clearedBookingSubscription, splitBookingSource, subscriptionAppliesOn } from "./booking-draft.ts";
import { fetchAllRows } from "./all-rows.ts";

test("booking defaults preserve the client card's source details", () => {
  assert.deepEqual(splitBookingSource("Інше", "Картка клієнта"), { source: "Інше", source_detail: "Картка клієнта" });
  assert.deepEqual(splitBookingSource("Інше: рекомендація: сусіди", "wrong"), { source: "Інше", source_detail: "рекомендація: сусіди" });
  assert.deepEqual(splitBookingSource("Telegram", "wrong"), { source: "Telegram", source_detail: "" });
});

test("clearing a client clears the previous package and its payment", () => {
  assert.deepEqual(clearedBookingSubscription, { subscription_id: null, subscription_plan: "", amount: "0", amount_override: false, payment_status: "не оплачено" });
});

test("Kyiv booking dates and actual check-in times are independent of browser timezone", () => {
  assert.equal(businessDate("2026-12-05T22:15:00Z"), "2026-12-06");
  assert.equal(businessDateTime("2026-12-06", "10:00"), "2026-12-06T08:00:00.000Z");
  assert.equal(businessTime("2026-12-06T08:00:00Z"), "10:00");
  assert.equal(businessDateTime("2026-07-05", "10:00"), "2026-07-05T07:00:00.000Z");
  assert.equal(businessDateTime("2026-03-29", "03:30"), null);
  assert.equal(businessDateTime("2026-10-25", "03:30"), "2026-10-25T00:30:00.000Z");
  assert.equal(businessDateTime("2026-02-31", "10:00"), null);
  assert.equal(addCalendarDays("2026-03-28", 2), "2026-03-30");
  assert.equal(startOfBusinessWeek("2026-03-29"), "2026-03-23");
  assert.equal(endOfBusinessMonth("2028-02-02"), "2028-02-29");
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

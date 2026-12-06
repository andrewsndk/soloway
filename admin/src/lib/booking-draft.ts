const subscriptionDateFormatter = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit",
});

export function subscriptionDate(iso: string) {
  return subscriptionDateFormatter.format(new Date(iso));
}

export function isOtherSource(value?: string | null) {
  return /^інше\s*(?::|$)/i.test(value?.trim() ?? "");
}

export function splitBookingSource(source?: string | null, fallbackDetail = "") {
  const value = source?.trim() ?? "";
  if (!isOtherSource(value)) return { source: value, source_detail: "" };
  const colon = value.indexOf(":");
  return { source: "Інше", source_detail: (colon < 0 ? "" : value.slice(colon + 1).trim()) || fallbackDetail.trim() };
}

export function subscriptionAppliesOn(
  subscription: { status: string; starts_at: string | null; expires_at: string | null },
  visitDate: string,
) {
  if (subscription.status === "pending") return true;
  return subscription.status === "active" && Boolean(visitDate && subscription.starts_at) &&
    visitDate >= subscriptionDate(subscription.starts_at!) &&
    (!subscription.expires_at || visitDate < subscriptionDate(subscription.expires_at));
}

// Read-only guidance for the calendar flow. Contract and completion rules stay unchanged.
export function calendarCoverage(
  subscription: Parameters<typeof subscriptionAppliesOn>[0] & {
    paid_at: string | null;
    visits_used: number;
    visits_limit: number | null;
  },
  visitDate: string,
) {
  const startsOn = subscription.starts_at ? subscriptionDate(subscription.starts_at) : null;
  const paid = Boolean(subscription.paid_at);
  if (!visitDate) return null;
  if (startsOn && visitDate < startsOn) return { kind: "future", startsOn, paid } as const;
  if (subscription.status === "pending") return { kind: "pending", startsOn, paid } as const;
  if (!subscriptionAppliesOn(subscription, visitDate)) return { kind: "outside" } as const;
  const remaining = subscription.visits_limit == null ? null : Math.max(0, subscription.visits_limit - subscription.visits_used);
  if (remaining === 0) return { kind: "exhausted" } as const;
  return { kind: "covered", remaining } as const;
}

export const clearedBookingSubscription = {
  subscription_id: null,
  subscription_plan: "",
  amount: "0",
  amount_override: false,
  payment_status: "не оплачено",
} as const;

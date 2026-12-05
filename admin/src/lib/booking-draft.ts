const subscriptionDateFormatter = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit",
});

function subscriptionDate(iso: string) {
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

export const clearedBookingSubscription = {
  subscription_id: null,
  subscription_plan: "",
  amount: "0",
  amount_override: false,
  payment_status: "не оплачено",
} as const;

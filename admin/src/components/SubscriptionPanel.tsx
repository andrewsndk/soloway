import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, CreditCard, Star } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getSubscriptionPlan, addThirtyDays, subscriptionLabel, subscriptionStartFromBookingDate, completedSubscriptionVisit } from "@/lib/subscriptions";
import { formatVisitUAH } from "@/lib/pricing";
import { toast } from "sonner";
import { invalidateSubscriptions } from "@/lib/subscription-cache";

export function SubscriptionPanel({ clientId, compact = false, subscriptionId, bookingId, readOnly = false }: { clientId: string; compact?: boolean; subscriptionId?: string | null; bookingId?: string; readOnly?: boolean }) {
  const qc = useQueryClient();
  const bookingContext = subscriptionId !== undefined;
  const [paymentMethod, setPaymentMethod] = useState<"" | "оплачено готівкою" | "оплачено карткою">("");
  const { data: subscription } = useQuery({
    queryKey: bookingContext ? ["booking-subscription", subscriptionId] : ["client-subscription", clientId],
    enabled: !bookingContext || Boolean(subscriptionId),
    queryFn: async () => {
      let query = supabase.from("client_subscriptions").select("*").eq("client_id", clientId);
      if (bookingContext) query = query.eq("id", subscriptionId!);
      const { data, error } = await query.order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const { data: packageVisits = [], isPending: visitsLoading, isError: visitsError } = useQuery({
    queryKey: ["subscription-visits", subscription?.id],
    enabled: Boolean(subscription?.id && bookingId),
    queryFn: async () => {
      const { data, error } = await supabase.from("bookings").select("id,status,visit_date,visit_time,created_at").eq("subscription_id", subscription!.id).order("visit_date").order("visit_time").order("created_at").order("id");
      if (error) throw error;
      return data ?? [];
    },
  });
  const { data: firstBooking } = useQuery({
    queryKey: ["subscription-first-booking", subscription?.id],
    enabled: Boolean(subscription?.id && subscription.status === "pending" && !readOnly),
    queryFn: async () => {
      const { data, error } = await supabase.from("bookings").select("id,visit_date,amount,payment_status").eq("subscription_id", subscription!.id).order("visit_date", { ascending: true }).limit(1).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const { data: prepayment } = useQuery({
    queryKey: ["subscription-prepayment", subscription?.id],
    enabled: Boolean(subscription?.id && subscription.status === "pending" && !readOnly),
    queryFn: async () => {
      const { data, error } = await supabase.from("subscription_prepayments").select("*").eq("subscription_id", subscription!.id).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const prepaidMethod = prepayment?.payment_method === "card" ? "оплачено карткою" : "оплачено готівкою";
  const activateMut = useMutation({
    mutationFn: async (selectedPaymentMethod: "оплачено готівкою" | "оплачено карткою") => {
      if (!subscription || subscription.status !== "pending") return;
      const { data: charge, error: chargeError } = await supabase
        .from("bookings")
        .select("id")
        .eq("subscription_id", subscription.id)
        .gt("amount", 0)
        .maybeSingle();
      if (chargeError) throw chargeError;
      if (!charge && !prepayment) throw new Error("У бронюванні відсутня сума оплати абонемента. Спочатку перевірте оплату пакета.");
      if (prepayment && !firstBooking) throw new Error("Спочатку створіть перше бронювання за цим пакетом, потім активуйте його.");
      const now = new Date();
      const startAt = prepayment ? subscriptionStartFromBookingDate(firstBooking?.visit_date)! : subscription.starts_at ?? subscriptionStartFromBookingDate(firstBooking?.visit_date) ?? now.toISOString();
      const { data, error } = await supabase.from("client_subscriptions").update({
        status: "active",
        starts_at: startAt,
        expires_at: addThirtyDays(new Date(startAt)),
        paid_at: prepayment ? subscription.paid_at : now.toISOString(),
        activated_at: now.toISOString(),
      }).eq("id", subscription.id).select("*").single();
      if (error) throw error;
      const { error: bookingPaymentError } = await supabase
        .from("bookings")
        .update({ payment_status: selectedPaymentMethod })
        .eq("subscription_id", subscription.id)
        .gt("amount", 0)
        .eq("payment_status", "не оплачено");
      if (bookingPaymentError) throw bookingPaymentError;
      return data;
    },
    onSuccess: () => {
      toast.success("Абонемент активовано");
      invalidateSubscriptions(qc);
      qc.invalidateQueries({ queryKey: ["bookings"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  if ((bookingContext && !subscriptionId) || !subscription || (!bookingContext && ["cancelled", "expired", "exhausted"].includes(subscription.status))) return null;
  const plan = getSubscriptionPlan(subscription.plan_type);
  if (!plan) return null;
  const closed = ["cancelled", "expired", "exhausted"].includes(subscription.status);
  const statusLabel = ({ active: "Активний", pending: "Очікує активації", exhausted: "Використаний", expired: "Термін завершився", cancelled: "Скасований" } as Record<string, string>)[subscription.status] ?? subscription.status;
  const visitNumber = completedSubscriptionVisit(packageVisits, bookingId);
  const label = bookingContext
    ? visitsError ? "Дані списання недоступні" : visitsLoading ? "Завантаження візиту…" : visitNumber !== null ? `Візит ${visitNumber}${subscription.visits_limit ? ` із ${subscription.visits_limit}` : " за безлімітом"}` : "Візит ще не списано"
    : subscription.status === "active"
    ? subscriptionLabel(subscription.plan_type, subscription.visits_used, subscription.visits_limit, subscription.expires_at)
    : "Абонемент ★ очікує активації";
  const date = (value: string | null) => value ? new Date(value).toLocaleDateString("uk-UA", { timeZone: "Europe/Kyiv" }) : "—";
  const period = subscription.starts_at ? `Пакет з ${date(subscription.starts_at)}${subscription.expires_at ? ` до ${date(subscription.expires_at)}` : ""}` : "Період ще не почався";

  if (compact) {
    return (
      <div data-subscription-id={subscription.id} className={readOnly ? "mt-1 space-y-1 text-xs text-muted-foreground" : "mt-2 flex flex-wrap items-center gap-2 rounded-md border border-violet-200 bg-violet-50/60 px-2 py-1.5 text-xs"}>
        <span className="flex items-center gap-1 font-medium text-violet-900"><Star className="h-3.5 w-3.5" />{label}</span>
        <span className="break-words">{period}</span>
        {readOnly || closed ? <Badge variant="secondary">{statusLabel}</Badge> : subscription.status === "pending" && prepayment ? (
          <><Badge variant="secondary">Передоплату отримано</Badge><Button size="sm" onClick={() => activateMut.mutate(prepaidMethod)} disabled={activateMut.isPending}>Активувати</Button></>
        ) : subscription.status === "pending" ? (
          <>
            <Select value={paymentMethod} onValueChange={(value) => setPaymentMethod(value as typeof paymentMethod)}>
              <SelectTrigger className="h-7 w-[108px] px-2 text-xs"><SelectValue placeholder="Оплата" /></SelectTrigger>
              <SelectContent><SelectItem value="оплачено готівкою">Готівка</SelectItem><SelectItem value="оплачено карткою">Картка</SelectItem></SelectContent>
            </Select>
            <Button size="sm" className="h-7 px-2 text-xs" onClick={() => paymentMethod && activateMut.mutate(paymentMethod)} disabled={activateMut.isPending || !paymentMethod}>
              <CreditCard className="mr-1 h-3.5 w-3.5" />{activateMut.isPending ? "Активація..." : "Активувати"}
            </Button>
          </>
        ) : (
          <Badge variant="secondary" className="h-6">Активний</Badge>
        )}
      </div>
    );
  }

  return (
    <div data-subscription-id={subscription.id} className="rounded-lg border border-violet-200 bg-violet-50/60 p-3">
      <div className="mb-1 text-xs font-medium text-violet-800">{subscription.status === "pending" ? "Абонемент очікує активації" : "Поточний абонемент"}</div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-medium text-violet-900"><Star className="h-4 w-4" />{plan.label}</div>
        <Badge variant={subscription.status === "active" ? "default" : "secondary"}>{subscription.status === "active" ? "Активний" : "Очікує активації"}</Badge>
      </div>
      <div className="mt-1 text-sm text-violet-800">Вартість пакета: {formatVisitUAH(subscription.amount)}</div>
      {subscription.visits_limit !== null && <div className="mt-2 text-sm font-medium">Використано {subscription.visits_used} із {subscription.visits_limit} · Залишилось {Math.max(0, subscription.visits_limit - subscription.visits_used)}</div>}
      <div className="mt-1 text-xs text-violet-800">{period}</div>
      {subscription.status === "pending" && prepayment ? (
        <div className="mt-3 flex flex-wrap items-center gap-2"><Badge variant="secondary">Передоплату отримано · {prepayment.payment_method === "card" ? "картка" : "готівка"}</Badge><Button size="sm" onClick={() => activateMut.mutate(prepaidMethod)} disabled={activateMut.isPending}><CreditCard className="mr-2 h-4 w-4" />Активувати з першого візиту</Button></div>
      ) : subscription.status === "pending" ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Select value={paymentMethod} onValueChange={(value) => setPaymentMethod(value as typeof paymentMethod)}>
            <SelectTrigger className="w-[150px]"><SelectValue placeholder="Спосіб оплати" /></SelectTrigger>
            <SelectContent><SelectItem value="оплачено готівкою">Готівка</SelectItem><SelectItem value="оплачено карткою">Картка</SelectItem></SelectContent>
          </Select>
          <Button size="sm" onClick={() => paymentMethod && activateMut.mutate(paymentMethod)} disabled={activateMut.isPending || !paymentMethod}>
            <CreditCard className="mr-2 h-4 w-4" />{activateMut.isPending ? "Активація..." : "Оплату отримано · активувати"}
          </Button>
        </div>
      ) : (
        <div className="mt-2 flex items-center gap-1 text-xs text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" />{subscription.paid_at ? `Оплачено ${date(subscription.paid_at)}` : statusLabel}</div>
      )}
    </div>
  );
}

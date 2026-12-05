import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, CreditCard, Star } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { useFinanceAccess } from "@/lib/finance-access";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getSubscriptionPlan, subscriptionLabel, completedSubscriptionVisit, SUBSCRIPTION_PLANS } from "@/lib/subscriptions";
import { formatVisitUAH } from "@/lib/pricing";
import { toast } from "sonner";
import { invalidateSubscriptions } from "@/lib/subscription-cache";

const kyivToday = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

export function SubscriptionPanel({ clientId, compact = false, subscriptionId, bookingId, readOnly = false }: { clientId: string; compact?: boolean; subscriptionId?: string | null; bookingId?: string; readOnly?: boolean }) {
  const qc = useQueryClient();
  const bookingContext = subscriptionId !== undefined;
  const canRecordPayment = useFinanceAccess();
  const [paymentMethod, setPaymentMethod] = useState<"" | "cash" | "card">("");
  const [paymentAmount, setPaymentAmount] = useState<string | null>(null);
  const [paymentDate, setPaymentDate] = useState(kyivToday);
  const [startDate, setStartDate] = useState("");
  const [newPlan, setNewPlan] = useState("");
  const [nextForm, setNextForm] = useState(false);
  const [nextPlan, setNextPlan] = useState("");
  const [nextAmount, setNextAmount] = useState("");
  const [nextMethod, setNextMethod] = useState<"" | "cash" | "card">("");
  const [nextDate, setNextDate] = useState(kyivToday);
  const nextReference = useRef<string | null>(null);
  const { data: subscription, isPending: subscriptionLoading, isError: subscriptionError } = useQuery({
    queryKey: bookingContext ? ["booking-subscription", subscriptionId] : ["client-subscription", clientId],
    enabled: !bookingContext || Boolean(subscriptionId),
    queryFn: async () => {
      let query = supabase.from("client_subscriptions").select("*").eq("client_id", clientId);
      if (bookingContext) query = query.eq("id", subscriptionId!);
      else query = query.in("status", ["pending", "active"]).or(`status.eq.pending,expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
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
  const { data: bookingInfo } = useQuery({
    queryKey: ["subscription-first-booking", subscription?.id],
    enabled: Boolean(subscription?.id && subscription.status === "pending" && !readOnly),
    queryFn: async () => {
      const [first, charge] = await Promise.all([
        supabase.from("bookings").select("visit_date").eq("subscription_id", subscription!.id).not("status", "in", '("Скасовано","Не прийшли")').order("visit_date").limit(1).maybeSingle(),
        supabase.from("bookings").select("amount,payment_status").eq("subscription_id", subscription!.id).gt("amount", 0).maybeSingle(),
      ]);
      if (first.error) throw first.error;
      if (charge.error) throw charge.error;
      return { first: first.data, charge: charge.data };
    },
  });
  useEffect(() => {
    setStartDate("");
    setPaymentMethod("");
    setPaymentAmount(null);
    setPaymentDate(kyivToday());
  }, [subscription?.id]);
  const startOn = startDate || bookingInfo?.first?.visit_date || kyivToday();
  const paidInBooking = bookingInfo?.charge?.payment_status === "оплачено карткою" || bookingInfo?.charge?.payment_status === "оплачено готівкою";
  const paid = Boolean(subscription?.paid_at) || paidInBooking;
  const amountValue = paymentAmount ?? String(bookingInfo?.charge?.amount ?? subscription?.amount ?? "");
  const { data: nextPayments = [] } = useQuery({
    queryKey: ["subscription-next-payments", clientId],
    enabled: canRecordPayment && !compact && !readOnly,
    queryFn: async () => {
      const { data, error } = await supabase.from("subscription_prepayments").select("id,plan_type,amount,payment_date").eq("client_id", clientId).is("subscription_id", null).order("payment_date");
      if (error) throw error;
      return data ?? [];
    },
  });
  const refresh = () => {
    invalidateSubscriptions(qc);
    void qc.invalidateQueries({ queryKey: ["bookings"] });
    void qc.invalidateQueries({ queryKey: ["subscription-prepayments"] });
    void qc.invalidateQueries({ queryKey: ["client-bookings"] });
    void qc.invalidateQueries({ queryKey: ["client-subscription-receipts", clientId] });
    void qc.invalidateQueries({ queryKey: ["subscription-next-payments", clientId] });
  };
  const payMut = useMutation({
    mutationFn: async () => {
      const amount = Number(amountValue.replace(",", "."));
      if (!subscription || !paymentMethod || !paymentDate || !Number.isFinite(amount) || amount <= 0) throw new Error("Перевірте суму, спосіб і дату оплати");
      const { error } = await supabase.rpc("record_subscription_payment", { p_subscription_id: subscription.id, p_amount: amount, p_method: paymentMethod, p_paid_on: paymentDate });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Оплату зафіксовано. Абонемент ще не активовано."); refresh(); },
    onError: (error: Error) => toast.error(error.message),
  });
  const activateMut = useMutation({
    mutationFn: async () => {
      if (!subscription || !startOn) throw new Error("Оберіть дату початку");
      const { error } = await supabase.rpc("activate_subscription", { p_subscription_id: subscription.id, p_starts_on: startOn });
      if (error) throw error;
    },
    onSuccess: () => { toast.success(startOn > kyivToday() ? `Початок дії: ${startOn.split("-").reverse().join(".")}` : "Абонемент активовано"); refresh(); },
    onError: (error: Error) => toast.error(error.message),
  });
  const createMut = useMutation({
    mutationFn: async () => {
      const chosen = getSubscriptionPlan(newPlan);
      if (!chosen) throw new Error("Оберіть тип абонемента");
      const { error } = await supabase.rpc("prepare_subscription", { p_client_id: clientId, p_plan: chosen.key, p_amount: chosen.amount });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Абонемент створено. Можна зафіксувати оплату зараз або пізніше."); setNewPlan(""); refresh(); },
    onError: (error: Error) => toast.error(error.message),
  });
  const nextMut = useMutation({
    mutationFn: async () => {
      const amount = Number(nextAmount.replace(",", "."));
      if (!getSubscriptionPlan(nextPlan) || !nextMethod || !nextDate || !Number.isFinite(amount) || amount <= 0) throw new Error("Перевірте пакет, суму, спосіб і дату оплати");
      const reference = nextReference.current ??= crypto.randomUUID();
      const { error } = await supabase.rpc("record_next_subscription_payment", { p_client_id: clientId, p_plan: nextPlan, p_amount: amount, p_method: nextMethod, p_paid_on: nextDate, p_reference: reference });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Оплату наступного пакета зафіксовано. Поточний пакет не змінено."); nextReference.current = null; setNextForm(false); setNextPlan(""); setNextAmount(""); setNextMethod(""); setNextDate(kyivToday()); refresh(); },
    onError: (error: Error) => toast.error(error.message),
  });
  const nextRows = nextPayments.length > 0 && <div className="space-y-1 text-sm">
    <div className="font-medium">Передоплати, що очікують нового пакета</div>
    {nextPayments.map(p => <div key={p.id}>{getSubscriptionPlan(p.plan_type)?.label} · {formatVisitUAH(p.amount)}</div>)}
  </div>;
  if ((bookingContext && (!subscriptionId || !subscription)) || (readOnly && !subscription)) return null;
  if (!subscription) {
    if (subscriptionLoading) return null;
    if (subscriptionError) return <p role="alert" className="text-sm text-destructive">Не вдалося завантажити абонементи.</p>;
    return <div className="space-y-2 rounded-lg border border-violet-200 p-3">
      <p className="text-sm font-medium">Немає відкритого абонемента</p>
      {nextRows}
      <div className="flex flex-wrap gap-2">
        <Select value={newPlan} onValueChange={setNewPlan}><SelectTrigger aria-label="Тип нового абонемента" className="w-64"><SelectValue placeholder="Тип абонемента" /></SelectTrigger>
          <SelectContent>{SUBSCRIPTION_PLANS.map(p => <SelectItem key={p.key} value={p.key}>{p.label}</SelectItem>)}</SelectContent></Select>
        <Button type="button" size="sm" disabled={!newPlan || createMut.isPending} onClick={() => createMut.mutate()}>Створити абонемент</Button>
      </div>
    </div>;
  }
  const plan = getSubscriptionPlan(subscription.plan_type);
  if (!plan) return null;
  const closed = ["cancelled", "expired", "exhausted"].includes(subscription.status);
  const future = subscription.status === "active" && Boolean(subscription.starts_at && new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(subscription.starts_at)) > kyivToday());
  const statusLabel = future ? "Заплановано" : ({ active: "Активний", pending: "Очікує активації", exhausted: "Використаний", expired: "Термін завершився", cancelled: "Скасований" } as Record<string, string>)[subscription.status] ?? subscription.status;
  const visitNumber = completedSubscriptionVisit(packageVisits, bookingId);
  const label = bookingContext
    ? visitsError ? "Дані списання недоступні" : visitsLoading ? "Завантаження візиту…" : visitNumber !== null ? `Візит ${visitNumber}${subscription.visits_limit ? ` із ${subscription.visits_limit}` : " за безлімітом"}` : "Візит ще не списано"
    : subscription.status === "active"
    ? subscriptionLabel(subscription.plan_type, subscription.visits_used, subscription.visits_limit, subscription.expires_at)
    : "Абонемент ★ очікує активації";
  const date = (value: string | null) => value ? new Date(value).toLocaleDateString("uk-UA", { timeZone: "Europe/Kyiv" }) : "—";
  const period = subscription.starts_at ? `Пакет з ${date(subscription.starts_at)}${subscription.expires_at ? ` до ${date(subscription.expires_at)}` : ""}` : "Період ще не почався";

  const pendingControls = !readOnly && subscription.status === "pending" && (
    <div className="flex flex-wrap items-end gap-2">
      {paid ? <>
        <Badge variant="secondary">Оплачено · {formatVisitUAH(Number(bookingInfo?.charge?.amount ?? subscription.amount))}</Badge>
        <label className="text-xs">Початок дії<Input type="date" aria-label="Дата початку абонемента" value={startOn} onChange={(e) => setStartDate(e.target.value)} className="h-8" /></label>
        <Button type="button" size="sm" disabled={activateMut.isPending || !startOn} onClick={() => activateMut.mutate()}>{startOn > kyivToday() ? "Запланувати початок" : "Активувати"}</Button>
      </> : canRecordPayment ? <>
        <label className="text-xs">Отримано, ₴<Input type="text" inputMode="decimal" aria-label="Фактична сума оплати" value={amountValue} onChange={(e) => setPaymentAmount(e.target.value)} className="h-8 w-24" /></label>
        <label className="text-xs">Дата оплати<Input type="date" aria-label="Дата оплати" max={kyivToday()} value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} className="h-8" /></label>
        <Select value={paymentMethod} onValueChange={(value) => setPaymentMethod(value as typeof paymentMethod)}>
          <SelectTrigger aria-label="Спосіб оплати абонемента" className="h-8 w-32"><SelectValue placeholder="Спосіб оплати" /></SelectTrigger>
          <SelectContent><SelectItem value="cash">Готівка</SelectItem><SelectItem value="card">Картка</SelectItem></SelectContent>
        </Select>
        <Button type="button" size="sm" disabled={payMut.isPending || !paymentMethod || !paymentDate || !(Number(amountValue.replace(",", ".")) > 0)} onClick={() => payMut.mutate()}><CreditCard className="mr-1 h-4 w-4" />Зафіксувати оплату</Button>
      </> : <span className="text-xs">Очікує оплати від відповідального за фінанси.</span>}
    </div>
  );
  if (compact) {
    return (
      <div data-subscription-id={subscription.id} className={readOnly ? "mt-1 space-y-1 text-xs text-muted-foreground" : "mt-2 flex flex-wrap items-center gap-2 rounded-md border border-violet-200 bg-violet-50/60 px-2 py-1.5 text-xs"}>
        <span className="flex items-center gap-1 font-medium text-violet-900"><Star className="h-3.5 w-3.5" />{label}</span>
        <span className="break-words">{period}</span>
        {readOnly || closed || subscription.status !== "pending" ? <Badge variant="secondary">{statusLabel}</Badge> : pendingControls}
      </div>
    );
  }

  return (
    <div data-subscription-id={subscription.id} className="rounded-lg border border-violet-200 bg-violet-50/60 p-3">
      <div className="mb-1 text-xs font-medium text-violet-800">{subscription.status === "pending" ? "Абонемент очікує активації" : "Поточний абонемент"}</div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-medium text-violet-900"><Star className="h-4 w-4" />{plan.label}</div>
        <Badge variant={subscription.status === "active" ? "default" : "secondary"}>{statusLabel}</Badge>
      </div>
      <div className="mt-1 text-sm text-violet-800">Вартість пакета: {formatVisitUAH(subscription.amount)}</div>
      {subscription.visits_limit !== null && <div className="mt-2 text-sm font-medium">Використано {subscription.visits_used} із {subscription.visits_limit} · Залишилось {Math.max(0, subscription.visits_limit - subscription.visits_used)}</div>}
      <div className="mt-1 text-xs text-violet-800">{period}</div>
      {subscription.status === "pending" ? <div className="mt-3">{pendingControls}</div> : (
        <div className="mt-2 flex items-center gap-1 text-xs text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" />{subscription.paid_at ? `Оплачено ${date(subscription.paid_at)}` : statusLabel}</div>
      )}
      {canRecordPayment && !readOnly && subscription.status === "active" && <div className="mt-3 space-y-2 border-t border-violet-200 pt-2">
        {nextRows}
        <Button type="button" size="sm" variant="outline" disabled={nextMut.isPending} onClick={() => setNextForm(!nextForm)}>{nextForm ? "Закрити форму" : "Передоплата наступного пакета"}</Button>
        {nextForm && <div className="flex flex-wrap items-end gap-2">
          <Select value={nextPlan} onValueChange={(v) => { setNextPlan(v); setNextAmount(String(getSubscriptionPlan(v)?.amount ?? "")); }}><SelectTrigger className="w-60" aria-label="Тип наступного абонемента"><SelectValue placeholder="Тип пакета" /></SelectTrigger><SelectContent>{SUBSCRIPTION_PLANS.map(p => <SelectItem key={p.key} value={p.key}>{p.label}</SelectItem>)}</SelectContent></Select>
          <label className="text-xs">Сума, ₴<Input inputMode="decimal" value={nextAmount} onChange={(e) => setNextAmount(e.target.value)} className="w-24" /></label>
          <label className="text-xs">Дата оплати<Input type="date" value={nextDate} max={kyivToday()} onChange={(e) => setNextDate(e.target.value)} /></label>
          <Select value={nextMethod} onValueChange={(v) => setNextMethod(v as typeof nextMethod)}><SelectTrigger className="w-32" aria-label="Спосіб передоплати наступного пакета"><SelectValue placeholder="Спосіб оплати" /></SelectTrigger><SelectContent><SelectItem value="cash">Готівка</SelectItem><SelectItem value="card">Картка</SelectItem></SelectContent></Select>
          <Button type="button" size="sm" disabled={nextMut.isPending || !nextPlan || !nextMethod || !nextDate || !(Number(nextAmount.replace(",", ".")) > 0)} onClick={() => nextMut.mutate()}>Записати передоплату</Button>
        </div>}
      </div>}
    </div>
  );
}

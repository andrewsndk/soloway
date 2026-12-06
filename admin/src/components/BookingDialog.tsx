import { calendarCoverage, clearedBookingSubscription, isOtherSource, splitBookingSource, subscriptionAppliesOn } from "@/lib/booking-draft";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { invalidateSubscriptions } from "@/lib/subscription-cache";
import { canSeeVisitAmounts } from '@/lib/finance-access';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { fetchSettings, type AppSettings } from "@/lib/settings";
import { calcAmount } from "@/lib/pricing";
import { PAYMENT_STATUSES, statusAfterPaymentChange } from "@/lib/payment";
import { compactDiff, logActionQuietly } from "@/lib/audit";
import { formatPhoneForUkraineInput, normalizePhone } from "@/lib/phone";
import { BirthdayBadge } from "@/components/BirthdayBadge";
import { SoloAssistantCard } from "@/components/SoloAssistant";
import { Banknote, CircleAlert, CreditCard, X } from "lucide-react";
import { toast } from "sonner";
import { LunchStatusSelect } from "@/components/LunchStatus";
import type { LunchStatus } from "@/lib/lunch";
import { getSubscriptionPlan, SUBSCRIPTION_PLANS, type SubscriptionPlan } from "@/lib/subscriptions";

const visibleBookingFormats = (settings: AppSettings) => settings.formats;

const TIME_OPTIONS = Array.from({ length: 49 }, (_, index) => {
  const minutes = index * 30;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
});

function timeToMinutes(value?: string | null) {
  const normalized = value?.slice(0, 5) ?? "";
  const match = /^(\d{2}):(\d{2})$/.exec(normalized);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours === 24 && minutes === 0) return 24 * 60;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function minutesToTime(totalMinutes: number) {
  const minutes = Math.max(0, Math.min(24 * 60, Math.round(totalMinutes)));
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

function durationHoursFromTimes(start?: string | null, end?: string | null) {
  const startMinutes = timeToMinutes(start);
  const endMinutes = timeToMinutes(end);
  if (startMinutes == null || endMinutes == null || endMinutes <= startMinutes) return null;
  return (endMinutes - startMinutes) / 60;
}

function endTimeFromStartAndHours(start?: string | null, hours?: string | number | null) {
  const startMinutes = timeToMinutes(start);
  const duration = Number(hours);
  if (startMinutes == null || !(duration > 0)) return "13:00";
  return minutesToTime(startMinutes + duration * 60);
}

function bookingFormatLabel(format: { key: string; label: string }) {
  return format.key === "other" ? "Кастомний час" : format.label;
}

type BookingDraft = {
  id?: string;
  client_id?: string | null;
  parent_name: string;
  child_name: string;
  phone: string;
  format: string;
  hours: string;
  custom_end_time: string;
  visit_date: string;
  visit_time: string;
  source: string;
  source_detail: string;
  extra_services: string[];
  amount: string;
  amount_override: boolean;
  payment_status: string;
  parent_comment: string;
  teacher_comment: string;
  status: string;
  lunch_status: LunchStatus | "";
  subscription_id?: string | null;
  subscription_plan: SubscriptionPlan | "";
};

const emptyDraft = (): BookingDraft => ({
  client_id: null,
  parent_name: "",
  child_name: "",
  phone: "",
  format: "hour_3",
  hours: "",
  custom_end_time: "13:00",
  visit_date: new Date().toISOString().slice(0, 10),
  visit_time: "10:00",
  source: "Instagram",
  source_detail: "",
  extra_services: [],
  amount: "0",
  amount_override: false,
  payment_status: "не оплачено",
  parent_comment: "",
  teacher_comment: "",
  status: "Нове",
  lunch_status: "",
  subscription_id: null,
  subscription_plan: "",
});

export function BookingDialog({
  open,
  onOpenChange,
  initial,
  defaults,
  calendarVisit = false,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  initial?: Partial<BookingDraft> & { id?: string };
  defaults?: Partial<BookingDraft>;
  calendarVisit?: boolean;
  onSaved?: (visitDate: string) => void;
}) {
  const qc = useQueryClient();
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: fetchSettings });
  const { data: clients } = useQuery({
    queryKey: ["booking-dialog-clients"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("clients")
        .select("id,parent_name,child_name,phone,phone_normalized,attention_label,child_birthdate")
        .order("child_name", { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
    enabled: open,
  });
  const [draft, setDraft] = useState<BookingDraft>(emptyDraft);
  const [ignoredSubscriptionId, setIgnoredSubscriptionId] = useState<string | null>(null);
  const { data: openSubscription, isPending: packageLoading, isError: packageError } = useQuery({
    queryKey: ["booking-dialog-subscription", draft.client_id],
    enabled: open && Boolean(draft.client_id),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("client_subscriptions")
        .select("id,plan_type,status,visits_used,visits_limit,starts_at,expires_at,paid_at")
        .eq("client_id", draft.client_id!)
        .in("status", ["pending", "active"])
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  useEffect(() => {
    if (open) {
      setIgnoredSubscriptionId(null);
      const nextDraft = { ...emptyDraft(), ...defaults, ...initial } as BookingDraft;
      const parsedSource = splitBookingSource(nextDraft.source, nextDraft.source_detail);
      const custom_end_time = nextDraft.format === "other"
        ? initial?.custom_end_time || defaults?.custom_end_time || endTimeFromStartAndHours(nextDraft.visit_time, nextDraft.hours)
        : nextDraft.custom_end_time;
      setDraft({ ...nextDraft, ...parsedSource, custom_end_time });
    }
  }, [open, initial, defaults]);

  const coverage = calendarVisit && openSubscription ? calendarCoverage(openSubscription, draft.visit_date) : null;

  useEffect(() => {
    if (!open || draft.id || draft.subscription_id || draft.subscription_plan || !openSubscription || ignoredSubscriptionId === openSubscription.id) return;
    if (!draft.visit_date || !subscriptionAppliesOn(openSubscription, draft.visit_date)) return;
    if (calendarVisit && calendarCoverage(openSubscription, draft.visit_date)?.kind !== "covered") return;
    const plan = getSubscriptionPlan(openSubscription.plan_type);
    if (!plan) return;
    setDraft((current) => ({
      ...current,
      subscription_id: openSubscription.id,
      subscription_plan: plan.key,
      format: plan.format,
      amount: "0",
      amount_override: false,
    }));
  }, [draft.id, draft.subscription_id, draft.subscription_plan, draft.visit_date, ignoredSubscriptionId, open, openSubscription, calendarVisit]);

  const customDurationHours = useMemo(
    () => durationHoursFromTimes(draft.visit_time, draft.custom_end_time),
    [draft.visit_time, draft.custom_end_time],
  );

  const computedAmount = useMemo(() => {
    if (!settings) return 0;
    if (draft.subscription_plan) return getSubscriptionPlan(draft.subscription_plan)?.amount ?? 0;
    return calcAmount(draft.format, draft.format === "other" ? customDurationHours : null, settings);
  }, [customDurationHours, draft.format, settings, draft.subscription_plan]);

  const selectedClient = useMemo(
    () => clients?.find((client) => client.id === draft.client_id) ?? null,
    [clients, draft.client_id],
  );

  const clientSuggestions = useMemo(() => {
    const query = draft.child_name.trim().toLowerCase();
    const phoneQuery = normalizePhone(draft.phone);
    if (!clients || draft.client_id || (query.length < 1 && phoneQuery.length < 6)) return [];
    return clients
      .filter((client) => {
        const child = (client.child_name ?? "").toLowerCase();
        const parent = (client.parent_name ?? "").toLowerCase();
        const phone = (client.phone ?? "").toLowerCase();
        const normalizedPhone = client.phone_normalized ?? normalizePhone(client.phone);
        return (
          (query.length > 0 && (child.includes(query) || parent.includes(query) || phone.includes(query))) ||
          (phoneQuery.length >= 6 && normalizedPhone.includes(phoneQuery))
        );
      })
      .slice(0, 8);
  }, [clients, draft.child_name, draft.client_id, draft.phone]);

  const applyClient = (client: NonNullable<typeof clients>[number]) => {
    setDraft((current) => ({
      ...current,
      ...(current.client_id !== client.id && current.subscription_id ? clearedBookingSubscription : {}),
      client_id: client.id,
      parent_name: client.parent_name ?? "",
      child_name: client.child_name ?? "",
      phone: client.phone ?? "",
    }));
  };

  const detachClient = (current: BookingDraft) => ({
    ...current,
    ...(current.subscription_id ? clearedBookingSubscription : {}),
    client_id: null,
  });
  const clearSelectedClient = () => setDraft(detachClient);
  const identityLocked = Boolean(draft.id && draft.subscription_id);

  const updateVisitDate = (visit_date: string) => {
    setDraft((current) => ({
      ...current,
      ...(!current.id && openSubscription && current.subscription_id === openSubscription.id &&
        (calendarVisit ? calendarCoverage(openSubscription, visit_date)?.kind !== "covered" : !subscriptionAppliesOn(openSubscription, visit_date))
        ? clearedBookingSubscription : {}),
      visit_date,
    }));
  };

  useEffect(() => {
    if (draft.format === "other" && customDurationHours != null && String(customDurationHours) !== draft.hours) {
      setDraft((d) => ({ ...d, hours: String(customDurationHours) }));
    }
  }, [customDurationHours, draft.format, draft.hours]);

  useEffect(() => {
    if (!settings) return;
    // A linked booking stores either the package payment or a covered visit (0).
    setDraft((d) => d.amount_override || d.subscription_id
      ? d
      : { ...d, amount: String(computedAmount) });
  }, [computedAmount, draft.amount_override, open, settings]);

  const mutation = useMutation({
    mutationFn: async () => {
      if (!settings) throw new Error("Налаштування не завантажились");
      if (!draft.visit_date) throw new Error("Оберіть дату візиту");
      if (calendarVisit && !draft.visit_time) throw new Error("Оберіть час візиту");
      if (!draft.parent_name.trim() || !draft.child_name.trim()) {
        throw new Error("Вкажіть ім'я батьків та дитини");
      }
      if (draft.format === "other" && customDurationHours == null) {
        throw new Error("Оберіть коректний кастомний час з 00:00 до 24:00");
      }
      if (draft.phone && !/^[+0-9\s()-]{5,}$/.test(draft.phone)) {
        throw new Error("Невірний формат телефону");
      }
      if (isOtherSource(draft.source) && !draft.source_detail.trim()) {
        throw new Error("Вкажіть, звідки саме прийшла заявка");
      }
      if (draft.status === "Завершено" && !draft.teacher_comment.trim()) {
        throw new Error("Для завершеного візиту додайте короткий коментар: що робила дитина і що її захопило");
      }
      if (draft.status === "Завершено" && !draft.lunch_status) {
        throw new Error("Вкажіть, чи брали дитині додатковий обід і чи він оплачений");
      }

      let clientId: string | null = null;
      const parent = draft.parent_name.trim();
      const child = draft.child_name.trim();
      const phone = formatPhoneForUkraineInput(draft.phone.trim());
      const phoneNormalized = normalizePhone(phone);

      if (draft.client_id) {
        clientId = draft.client_id;
      } else {
        const nameMatches = await supabase
          .from("clients")
          .select("id,parent_name,child_name,phone,phone_normalized")
          .ilike("parent_name", parent)
          .ilike("child_name", child)
          .limit(1);
        if (nameMatches.error) throw nameMatches.error;

        const phoneChildMatches = !nameMatches.data?.length && phoneNormalized
          ? await supabase
            .from("clients")
            .select("id,parent_name,child_name,phone,phone_normalized")
            .eq("phone_normalized", phoneNormalized)
            .ilike("child_name", child)
            .limit(1)
          : { data: null, error: null };
        if (phoneChildMatches.error) throw phoneChildMatches.error;

        const matches = nameMatches.data && nameMatches.data.length > 0
          ? nameMatches.data
          : phoneChildMatches.data;

        if (matches && matches.length > 0) {
          clientId = matches[0].id;
        } else {
          const { data: created, error: ce } = await supabase
            .from("clients")
            .insert({ parent_name: parent, child_name: child, phone: phone || null, phone_normalized: phoneNormalized || null })
            .select("*")
            .single();
          if (ce) throw ce;
          clientId = created.id;
          await logActionQuietly({
            action: "create",
            entityType: "client",
            entityId: created.id,
            entityLabel: `${created.child_name} · ${created.parent_name}`,
            summary: `Створено клієнта ${created.child_name} під час створення бронювання`,
            after: created,
          });
        }
      }

      let subscriptionId = draft.subscription_id ?? null;
      let bookingFormat = draft.format;
      let bookingPaymentStatus = draft.subscription_plan ? "не оплачено" : draft.payment_status;
      let bookingAmount = !draft.id && !draft.amount_override && !draft.subscription_plan
        ? computedAmount
        : Number(draft.amount) || 0;
      if (draft.subscription_plan) {
        const plan = getSubscriptionPlan(draft.subscription_plan);
        if (!plan || !clientId) throw new Error("Оберіть дитину для абонемента");
        bookingFormat = plan.format;
        if (subscriptionId) {
          const { data: linkedSubscription, error: linkedError } = await supabase
            .from("client_subscriptions")
            .select("id,client_id,plan_type,status,starts_at,expires_at,visits_limit,visits_used,paid_at")
            .eq("id", subscriptionId)
            .single();
          if (linkedError) throw linkedError;
          if (linkedSubscription.client_id !== clientId) throw new Error("Цей абонемент належить іншій дитині");
          if (!draft.id && !subscriptionAppliesOn(linkedSubscription, draft.visit_date)) {
            throw new Error("Абонемент не покриває цю дату. Оберіть звичайний формат або іншу дату.");
          }
          if (calendarVisit && calendarCoverage(linkedSubscription, draft.visit_date)?.kind !== "covered") {
            throw new Error("Абонемент більше не покриває візит. Повторно відкрийте форму, щоб перевірити пакет.");
          }
          if (linkedSubscription.plan_type !== plan.key) throw new Error("Тип бронювання не відповідає абонементу");
          bookingAmount = 0;
          if (draft.id) {
            const { data: savedBooking, error: savedError } = await supabase
              .from("bookings")
              .select("amount,subscription_id,payment_status")
              .eq("id", draft.id)
              .single();
            if (savedError) throw savedError;
            if (savedBooking.subscription_id !== subscriptionId) throw new Error("Бронювання змінилося. Відкрийте його повторно.");
            bookingPaymentStatus = savedBooking.payment_status;
            bookingAmount = Number(savedBooking.amount);
          }
        } else {
          const { data: currentPackage, error: currentPackageError } = await supabase.from("client_subscriptions")
            .select("status,starts_at,expires_at").eq("client_id", clientId).in("status", ["pending", "active"]).maybeSingle();
          if (currentPackageError) throw currentPackageError;
          if (currentPackage?.status === "active" &&
            (!currentPackage.expires_at || new Date(currentPackage.expires_at).getTime() > Date.now()) &&
            !subscriptionAppliesOn(currentPackage, draft.visit_date)) {
            throw new Error("Абонемент не покриває цю дату. Оберіть звичайний формат або іншу дату.");
          }
          const { data: packageId, error: packageError } = await supabase.rpc("prepare_subscription", { p_client_id: clientId, p_plan: plan.key, p_amount: plan.amount });
          if (packageError) throw packageError;
          subscriptionId = packageId;
          // The database anchors the first unpaid charge, or applies an earlier receipt.
          bookingAmount = 0;
        }
      }
      const nextStatus = statusAfterPaymentChange(draft.status, bookingPaymentStatus);
      const source = isOtherSource(draft.source)
        ? `${draft.source}: ${draft.source_detail.trim()}`
        : draft.source;
      const payload = {
        client_id: clientId,
        parent_name: parent,
        child_name: child,
        phone: phone || null,
        phone_normalized: phoneNormalized || null,
        format: bookingFormat,
        hours: bookingFormat === "other" ? customDurationHours : bookingFormat === "half_day" ? 6 : null,
        visit_date: draft.visit_date,
        visit_time: draft.visit_time || null,
        source: source || null,
        extra_services: draft.extra_services,
        amount: bookingAmount,
        amount_override: draft.amount_override,
        payment_status: bookingPaymentStatus,
        parent_comment: draft.parent_comment || null,
        teacher_comment: draft.teacher_comment || null,
        status: nextStatus,
        lunch_status: nextStatus === "Завершено" ? draft.lunch_status : null,
        subscription_id: subscriptionId,
        subscription_plan: draft.subscription_plan || null,
      };

      if (draft.id) {
        const { data: before } = await supabase.from("bookings").select("*").eq("id", draft.id).maybeSingle();
        const { data: updated, error } = await supabase.from("bookings").update(payload).eq("id", draft.id).select("*").single();
        if (error) throw error;
        await logActionQuietly({
          action: "update",
          entityType: "booking",
          entityId: draft.id,
          entityLabel: `${child} · ${draft.visit_date}`,
          summary: `Оновлено бронювання для ${child} на ${draft.visit_date}`,
          before: before ? compactDiff(before, updated) : null,
          after: updated,
        });
      } else {
        const { data: created, error } = await supabase.from("bookings").insert(payload).select("*").single();
        if (error) throw error;
        await logActionQuietly({
          action: "create",
          entityType: "booking",
          entityId: created.id,
          entityLabel: `${child} · ${draft.visit_date}`,
          summary: `Створено бронювання для ${child} на ${draft.visit_date}`,
          after: created,
        });
      }
    },
    onSuccess: () => {
      toast.success(draft.id ? "Бронювання оновлено" : "Бронювання створено");
      invalidateSubscriptions(qc);
      qc.invalidateQueries({ queryKey: ["bookings"] });
      qc.invalidateQueries({ queryKey: ["clients"] });
      qc.invalidateQueries({ queryKey: ["booking-dialog-clients"] });
      qc.invalidateQueries({ queryKey: ["clients-dashboard"] });
      qc.invalidateQueries({ queryKey: ["client-attention-labels"] });
      qc.invalidateQueries({ queryKey: ["client-bookings"] });
      qc.invalidateQueries({ queryKey: ["clients-with-stats"] });
      onSaved?.(draft.visit_date);
      onOpenChange(false);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!settings) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{draft.id ? "Редагувати бронювання" : "Нове бронювання"}</DialogTitle>
          <DialogDescription>
            Оберіть існуючу дитину зі списку або введіть дані вручну.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2 md:grid-cols-2">
          {selectedClient ? (
            <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/20 bg-primary/5 p-3 text-sm">
              <div>
                <span className="font-medium">Обрано клієнта: </span>
                {selectedClient.child_name} ({selectedClient.parent_name})
                <span className="ml-2 inline-flex flex-wrap gap-1 align-middle">
                  <BirthdayBadge birthdate={selectedClient.child_birthdate} className="mt-0" />
                  {selectedClient.attention_label ? (
                    <Badge variant="secondary">{selectedClient.attention_label}</Badge>
                  ) : null}
                </span>
              </div>
              <Button type="button" variant="ghost" size="sm" onClick={clearSelectedClient} disabled={identityLocked}>
                <X className="mr-1 h-4 w-4" />Змінити
              </Button>
            </div>
          ) : null}
          {draft.client_id ? (
            <div className="md:col-span-2">
              <SoloAssistantCard clientId={draft.client_id} childName={draft.child_name} />
            </div>
          ) : null}
          <Field label="Ім'я батька/матері *">
            <Input disabled={identityLocked} value={draft.parent_name} onChange={(e) => setDraft((current) => ({ ...detachClient(current), parent_name: e.target.value }))} />
          </Field>
          <Field label="Ім'я дитини *" className="relative">
            <Input disabled={identityLocked} value={draft.child_name} onChange={(e) => setDraft((current) => ({ ...detachClient(current), child_name: e.target.value }))} />
            {clientSuggestions.length > 0 ? (
              <div className="absolute z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-md border bg-background p-1 shadow-lg">
                {clientSuggestions.map((client) => (
                  <button
                    key={client.id}
                    type="button"
                    className="flex w-full items-start justify-between gap-2 rounded-sm px-3 py-2 text-left text-sm hover:bg-accent"
                    onClick={() => applyClient(client)}
                  >
                    <span>
                      <span className="font-medium">{client.child_name}</span>
                      <span className="text-muted-foreground"> ({client.parent_name})</span>
                      {client.phone ? <span className="block text-xs text-muted-foreground">{client.phone}</span> : null}
                    </span>
                    <span className="flex shrink-0 flex-wrap justify-end gap-1">
                      <BirthdayBadge birthdate={client.child_birthdate} className="mt-0" />
                      {client.attention_label ? (
                        <Badge variant="secondary">{client.attention_label}</Badge>
                      ) : null}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
          </Field>
          <Field label="Телефон">
            <Input disabled={identityLocked} value={draft.phone} onChange={(e) => setDraft((current) => ({ ...detachClient(current), phone: e.target.value }))} onBlur={() => setDraft((current) => ({ ...current, phone: formatPhoneForUkraineInput(current.phone) }))} placeholder="+380671112233" />
          </Field>
          <Field label="Звідки заявка">
            <Select value={draft.source} onValueChange={(v) => setDraft({ ...draft, source: v, source_detail: isOtherSource(v) ? draft.source_detail : "" })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {settings.sources.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          {isOtherSource(draft.source) ? (
            <Field label="Звідки саме">
              <Input
                value={draft.source_detail}
                onChange={(e) => setDraft({ ...draft, source_detail: e.target.value })}
                placeholder="Наприклад: сусіди, Google, знайомі, афіша..."
              />
            </Field>
          ) : null}
          <Field label="Формат відвідування">
            <Select value={draft.subscription_plan ? `subscription:${draft.subscription_plan}` : draft.format} onValueChange={(value) => {
              const linkedValue = draft.subscription_plan ? `subscription:${draft.subscription_plan}` : null;
              if (draft.id && draft.subscription_id && value !== linkedValue) {
                toast.error("Активований абонемент не можна відв’язати через редагування бронювання");
                return;
              }
              if (!draft.id && draft.subscription_id && value !== linkedValue) {
                const confirmed = window.confirm("У дитини є активний абонемент. Створити цей візит без списання з абонемента?");
                if (!confirmed) return;
                setIgnoredSubscriptionId(draft.subscription_id);
              }
              const subscriptionKey = value.startsWith("subscription:") ? value.slice("subscription:".length) : null;
              const plan = subscriptionKey ? getSubscriptionPlan(subscriptionKey) : null;
              if (plan) {
                if (calendarVisit) {
                  if (!openSubscription || coverage?.kind !== "covered" || openSubscription.plan_type !== plan.key) {
                    toast.error("Оберіть разовий візит або налаштуйте абонемент у картці клієнта.");
                    return;
                  }
                }
                if (openSubscription && !subscriptionAppliesOn(openSubscription, draft.visit_date) &&
                  (!openSubscription.expires_at || new Date(openSubscription.expires_at).getTime() > Date.now())) {
                  toast.error("Абонемент не покриває обрану дату");
                  return;
                }
                setIgnoredSubscriptionId(null);
                setDraft({ ...draft, subscription_plan: plan.key, subscription_id: openSubscription?.plan_type === plan.key && subscriptionAppliesOn(openSubscription, draft.visit_date) ? openSubscription.id : null, format: plan.format, amount: String(plan.amount), amount_override: false });
              } else {
                setDraft({ ...draft, format: value, subscription_plan: "", subscription_id: null });
              }
            }}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {visibleBookingFormats(settings).map((f) => <SelectItem key={f.key} value={f.key}>{bookingFormatLabel(f)}</SelectItem>)}
                {SUBSCRIPTION_PLANS.filter((plan) => !calendarVisit ||
                  (coverage?.kind === "covered" && openSubscription?.plan_type === plan.key)).map((plan) => <SelectItem key={plan.key} value={`subscription:${plan.key}`}>{plan.label}{canSeeVisitAmounts() ? ` · ${plan.amount} ₴` : ''}</SelectItem>)}
              </SelectContent>
            </Select>
            {calendarVisit && draft.client_id ? (
              <p role="status" className="mt-1 rounded-md border bg-muted/40 p-2 text-xs">
                {packageLoading ? "Перевіряємо абонемент…" :
                  packageError ? "Не вдалося перевірити абонемент. Спробуйте відкрити форму знову." :
                  coverage?.kind === "future" ? (coverage.paid ? "Абонемент оплачено. " : "") +
                    "Початок " + coverage.startsOn.split("-").reverse().join(".") + ". На обрану дату доступний разовий візит." :
                  coverage?.kind === "pending" ? (coverage.paid ? "Абонемент оплачено. " : "") +
                    "Очікує активації. Можна записати разовий візит." :
                  coverage?.kind === "exhausted" ? "В абонементі не залишилося візитів. Можна записати разовий візит." :
                  coverage?.kind === "outside" ? "Абонемент не покриває обрану дату. Можна записати разовий візит." :
                  coverage?.kind === "covered" && draft.subscription_id === openSubscription?.id ? <>
                    Візит покриває абонемент.{canSeeVisitAmounts() ? " Доплата за візит: 0 ₴." : ""}
                    {coverage.remaining == null ? " Безлімітний пакет." : " Візитів залишилось: " + coverage.remaining + "."}
                    {" Візит буде списано після завершення."}
                  </> : draft.visit_date ? "Разовий візит." : "Оберіть дату, щоб перевірити абонемент."}
              </p>
            ) : openSubscription && draft.subscription_id === openSubscription.id ? (
              <p className="text-xs text-violet-700">
                {openSubscription.status === "pending" ? "Абонемент очікує активації. До активації завершити візит за абонементом не можна." : openSubscription.visits_limit == null ? "Безлімітний абонемент покриває цей візит." : <>Абонемент: {openSubscription.visits_used}/{openSubscription.visits_limit}. Візит буде списано після завершення.</>}
              </p>
            ) : null}
          </Field>
          {draft.format === "other" ? (
            <Field label="Кастомний час *">
              <div className="grid grid-cols-2 gap-2">
                <Input
                  type="time"
                  aria-label="Час початку"
                  value={draft.visit_time}
                  onChange={(e) => setDraft({ ...draft, visit_time: e.target.value })}
                />
                <Input
                  type="time"
                  aria-label="Час завершення"
                  value={draft.custom_end_time}
                  onChange={(e) => setDraft({ ...draft, custom_end_time: e.target.value })}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                {customDurationHours != null
                  ? `Тривалість: ${customDurationHours.toLocaleString("uk-UA")} год`
                  : "Кінець має бути пізніше початку"}
              </p>
            </Field>
          ) : null}
          <Field label="Дата">
            <Input type="date" value={draft.visit_date} onChange={(e) => updateVisitDate(e.target.value)} />
          </Field>
          {draft.format !== "other" ? (
            <Field label="Час">
              <Input type="time" value={draft.visit_time} onChange={(e) => setDraft({ ...draft, visit_time: e.target.value })} />
            </Field>
          ) : null}
          <Field label="Статус">
            <Select value={draft.status} onValueChange={(v) => setDraft({ ...draft, status: v, lunch_status: v === "Завершено" ? draft.lunch_status : "" })}>
              <SelectTrigger className={`border ${statusStyle(draft.status).trigger}`}>
                <StatusLabel status={draft.status} />
              </SelectTrigger>
              <SelectContent>
                {settings.statuses.map((s) => (
                  <SelectItem key={s} value={s}>
                    <StatusLabel status={s} />
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {draft.status === "Завершено" ? (
            <LunchStatusSelect value={draft.lunch_status} onChange={(lunch_status) => setDraft({ ...draft, lunch_status })} />
          ) : null}
          {draft.subscription_plan ? <p className="md:col-span-2 text-sm text-muted-foreground">Оплату та дату початку пакета налаштовуйте в картці абонемента. Візит списується після завершення.</p> : <>
          <Field label={`Сума чеку, ₴ ${draft.amount_override ? "(вручну)" : "(авто)"}`}>
            <div className="flex items-center gap-2">
              <Input
                type={canSeeVisitAmounts() ? "number" : "text"}
                min="0"
                value={canSeeVisitAmounts() ? draft.amount : '****'}
                disabled={!draft.amount_override}
                onChange={(e) => setDraft({ ...draft, amount: e.target.value })}
              />
              <label className="flex items-center gap-1 text-xs whitespace-nowrap">
                <Checkbox
                  checked={draft.amount_override}
                  onCheckedChange={(v) => setDraft({ ...draft, amount_override: !!v })}
                />
                Вручну
              </label>
            </div>
          </Field>
          <Field label="Тип оплати">
            <Select
              value={draft.payment_status}
              onValueChange={(v) => setDraft({
                ...draft,
                payment_status: v,
                status: statusAfterPaymentChange(draft.status, v),
              })}
            >
              <SelectTrigger className={`border ${paymentStyle(draft.payment_status).trigger}`}>
                <PaymentStatusLabel status={draft.payment_status} />
              </SelectTrigger>
              <SelectContent>
                {PAYMENT_STATUSES.map((status) => (
                  <SelectItem key={status} value={status}>
                    <PaymentStatusLabel status={status} />
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          </>}

          <div className="md:col-span-2">
            <Label className="mb-2 block">Додаткові послуги</Label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {settings.extra_services.map((s) => {
                const checked = draft.extra_services.includes(s);
                return (
                  <label key={s} className="flex items-center gap-2 rounded-md border p-2 text-sm cursor-pointer hover:bg-accent/40">
                    <Checkbox
                      checked={checked}
                      onCheckedChange={(v) => {
                        const next = v
                          ? [...draft.extra_services, s]
                          : draft.extra_services.filter((x) => x !== s);
                        setDraft({ ...draft, extra_services: next });
                      }}
                    />
                    {s}
                  </label>
                );
              })}
            </div>
          </div>

          <Field label="Коментар від мами" className="md:col-span-2">
            <Textarea value={draft.parent_comment} onChange={(e) => setDraft({ ...draft, parent_comment: e.target.value })} rows={2} />
          </Field>
          <Field label="Коментар від вихователя" className="md:col-span-2">
            <Textarea value={draft.teacher_comment} onChange={(e) => setDraft({ ...draft, teacher_comment: e.target.value })} rows={2} />
          </Field>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Скасувати</Button>
          <Button onClick={() => mutation.mutate()} disabled={mutation.isPending ||
            (calendarVisit && Boolean(draft.client_id) && (packageLoading || packageError))}>
            {mutation.isPending ? "Збереження…" : calendarVisit ?
              (draft.subscription_id ? "Записати за абонементом" : "Записати разовий візит") : "Зберегти"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function paymentStyle(status?: string | null) {
  switch (status) {
    case "оплачено готівкою":
      return {
        icon: Banknote,
        iconClass: "text-emerald-700",
        trigger: "border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100",
      };
    case "оплачено карткою":
      return {
        icon: CreditCard,
        iconClass: "text-sky-700",
        trigger: "border-sky-200 bg-sky-50 text-sky-900 hover:bg-sky-100",
      };
    default:
      return {
        icon: CircleAlert,
        iconClass: "text-amber-700",
        trigger: "border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100",
      };
  }
}

function PaymentStatusLabel({ status }: { status?: string | null }) {
  const normalized = status || "не оплачено";
  const style = paymentStyle(normalized);
  const Icon = style.icon;

  return (
    <div className="inline-flex min-w-0 items-center gap-1.5 align-middle leading-none">
      <Icon className={`h-3.5 w-3.5 shrink-0 ${style.iconClass}`} />
      <span className="truncate leading-none">{normalized}</span>
    </div>
  );
}

function StatusLabel({ status }: { status: string }) {
  const style = statusStyle(status);

  return (
    <span className="flex min-w-0 items-center gap-2">
      <Badge className={`border px-2 py-0.5 font-semibold ${style.badge}`}>
        {status}
      </Badge>
    </span>
  );
}

function statusStyle(status?: string | null) {
  switch (status) {
    case "Завершено":
      return {
        trigger: "border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100",
        badge: "border-emerald-200 bg-emerald-100 text-emerald-900 hover:bg-emerald-100",
      };
    case "Підтверджено":
      return {
        trigger: "border-sky-200 bg-sky-50 text-sky-900 hover:bg-sky-100",
        badge: "border-sky-200 bg-sky-100 text-sky-900 hover:bg-sky-100",
      };
    case "Не прийшли":
      return {
        trigger: "border-violet-200 bg-violet-50 text-violet-900 hover:bg-violet-100",
        badge: "border-violet-200 bg-violet-100 text-violet-900 hover:bg-violet-100",
      };
    case "Скасовано":
      return {
        trigger: "border-red-200 bg-red-50 text-red-900 hover:bg-red-100",
        badge: "border-red-200 bg-red-100 text-red-900 hover:bg-red-100",
      };
    default:
      return {
        trigger: "border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100",
        badge: "border-amber-200 bg-amber-100 text-amber-900 hover:bg-amber-100",
      };
  }
}

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`space-y-1.5 ${className ?? ""}`}>
      <Label>{label}</Label>
      {children}
    </div>
  );
}

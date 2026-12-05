import { fetchAllRows } from "./all-rows";
import { supabase } from '@/integrations/supabase/client';
import type { Tables } from '@/integrations/supabase/types';

export type Prepayment = Tables<'subscription_prepayments'>;
export function fetchPrepaymentsForPeriod(start?: string, end?: string): Promise<Prepayment[]> {
  return fetchAllRows((from, to) => {
    let query = supabase.from("subscription_prepayments").select("*");
    if (start) query = query.gte("payment_date", start);
    if (end) query = query.lte("payment_date", end);
    return query.order("payment_date", { ascending: false }).order("id").range(from, to);
  });
}
export function fetchPrepayments(): Promise<Prepayment[]> {
  return fetchPrepaymentsForPeriod();
}
export function prepaymentsInRange(rows: Prepayment[], start: string, end = start) {
  return rows.filter(row => row.payment_date >= start && row.payment_date <= end);
}
export function addPrepayments<T extends { received: number; cash: number; card: number }>(money: T, rows: Prepayment[]): T & { prepaid: number } {
  const unique = [...new Map(rows.map(row => [row.id, row])).values()];
  const cash = unique.filter(row => row.payment_method === 'cash').reduce((s, row) => s + Number(row.amount), 0);
  const card = unique.filter(row => row.payment_method === 'card').reduce((s, row) => s + Number(row.amount), 0);
  return { ...money, received: money.received + cash + card, cash: money.cash + cash, card: money.card + card, prepaid: cash + card };
}

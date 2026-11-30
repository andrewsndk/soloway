import { supabase } from '@/integrations/supabase/client';
import type { Tables } from '@/integrations/supabase/types';

export type Prepayment = Tables<'subscription_prepayments'>;
export async function fetchPrepayments(): Promise<Prepayment[]> {
  const { data, error } = await supabase.from('subscription_prepayments').select('*').order('payment_date', { ascending: false });
  if (error) throw error;
  return data ?? [];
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

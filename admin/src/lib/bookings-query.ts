import { supabase } from "@/integrations/supabase/client";
import { fetchAllRows } from "./all-rows";

export function fetchBookings() {
  return fetchAllRows((from, to) => supabase.from("bookings").select("*")
    .order("visit_date", { ascending: false }).order("visit_time", { ascending: false })
    .order("id").range(from, to));
}

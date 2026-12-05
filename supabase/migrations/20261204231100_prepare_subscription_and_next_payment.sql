-- A closed or calendar-expired package must not block opening the next one.
create function public.prepare_subscription(p_client_id uuid, p_plan text, p_amount numeric)
returns uuid language plpgsql security invoker set search_path=public,pg_temp as $$
declare package public.client_subscriptions%rowtype; new_id uuid;
begin
  if p_plan is null or p_plan not in ('hour_1','hour_3','half_day','full_day','unlimited_month')
    or p_amount is null or p_amount <= 0 or p_amount = 'NaN'::numeric or p_amount >= 10000000000 or p_amount<>round(p_amount,2) then
    raise exception 'Перевірте тип і вартість абонемента';
  end if;
  perform 1 from public.clients where id=p_client_id for update;
  if not found then raise exception 'Клієнта не знайдено'; end if;
  update public.client_subscriptions set status='expired'
    where client_id=p_client_id and status='active' and expires_at<=now();
  select * into package from public.client_subscriptions where client_id=p_client_id and status in ('pending','active');
  if found then
    if package.plan_type<>p_plan then raise exception 'У дитини вже є відкритий абонемент іншого типу'; end if;
    return package.id;
  end if;
  insert into public.client_subscriptions(client_id,plan_type,amount,visits_limit)
    values(p_client_id,p_plan,p_amount,case when p_plan='unlimited_month' then null else 10 end) returning id into new_id;
  return new_id;
end $$;

create function public.record_next_subscription_payment(p_client_id uuid, p_plan text, p_amount numeric, p_method text, p_paid_on date, p_reference uuid)
returns uuid language plpgsql security invoker set search_path=public,pg_temp as $$
declare receipt public.subscription_prepayments%rowtype; new_id uuid; ref text;
begin
  if p_reference is null or p_plan is null or p_plan not in ('hour_1','hour_3','half_day','full_day','unlimited_month')
    or p_amount is null or p_amount <= 0 or p_amount = 'NaN'::numeric or p_amount >= 10000000000 or p_amount<>round(p_amount,2)
    or p_method is null or p_method not in ('cash','card') or p_paid_on is null or p_paid_on>(now() at time zone 'Europe/Kyiv')::date then
    raise exception 'Перевірте тип, суму, спосіб і дату оплати';
  end if;
  perform 1 from public.clients where id=p_client_id for update;
  if not found then raise exception 'Клієнта не знайдено'; end if;
  ref := 'NEXT-' || p_reference::text;
  select * into receipt from public.subscription_prepayments where reference=ref;
  if found then
    if (receipt.client_id,receipt.plan_type,receipt.amount,receipt.payment_method,receipt.payment_date)
      is not distinct from (p_client_id,p_plan,p_amount,p_method,p_paid_on) then return receipt.id; end if;
    raise exception 'Цей платіж уже зафіксовано з іншими даними';
  end if;
  if not exists(select 1 from public.client_subscriptions where client_id=p_client_id and status='active' and (expires_at is null or expires_at>now())) then
    raise exception 'Спочатку створіть чернетку нового абонемента, а тоді зафіксуйте оплату';
  end if;
  insert into public.subscription_prepayments(reference,client_id,plan_type,amount,payment_date,payment_method)
    values(ref,p_client_id,p_plan,p_amount,p_paid_on,p_method) returning id into new_id;
  return new_id;
end $$;
revoke all on function public.prepare_subscription(uuid,text,numeric), public.record_next_subscription_payment(uuid,text,numeric,text,date,uuid) from public,anon;
grant execute on function public.prepare_subscription(uuid,text,numeric), public.record_next_subscription_payment(uuid,text,numeric,text,date,uuid) to authenticated,service_role;

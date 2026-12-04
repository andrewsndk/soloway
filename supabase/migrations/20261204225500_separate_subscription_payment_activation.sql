-- A payment receipt, activation date and completed visit are independent events.
create or replace function public.validate_subscription_prepayment() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare package public.client_subscriptions%rowtype;
begin
  if tg_op='UPDATE' and (new.reference,new.client_id,new.plan_type,new.amount,new.payment_date,new.payment_method)
    is distinct from (old.reference,old.client_id,old.plan_type,old.amount,old.payment_date,old.payment_method) then
    raise exception 'Проведену передоплату не можна змінювати';
  end if;
  if tg_op='UPDATE' and old.subscription_id is not null and new.subscription_id is distinct from old.subscription_id then
    raise exception 'Передоплату вже прив’язано до абонемента';
  end if;
  if new.subscription_id is not null then
    select * into package from public.client_subscriptions where id=new.subscription_id for update;
    if not found or package.client_id is distinct from new.client_id or package.plan_type is distinct from new.plan_type
      or (tg_op='UPDATE' and package.amount is distinct from new.amount) then
      raise exception 'Передоплата не відповідає абонементу';
    end if;
    if tg_op='INSERT' and exists(select 1 from public.subscription_prepayments where subscription_id=package.id) then
      raise exception using errcode='23505', message='Передоплату за цим абонементом уже зафіксовано';
    end if;
    if (tg_op='INSERT' and (package.status <> 'pending' or package.paid_at is not null))
      or exists(select 1 from public.bookings where subscription_id=package.id and amount>0 and
        (tg_op='UPDATE' or payment_status is distinct from 'не оплачено')) then
      raise exception 'Оплату вже внесено. Повторна оплата заборонена';
    end if;
  end if;
  return new;
end $$;

create or replace function public.protect_subscription_payment() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if old.subscription_id is not null and new.subscription_id is not distinct from old.subscription_id and old.amount>0 then
    if old.payment_status in ('оплачено готівкою','оплачено карткою') and
       (new.amount is distinct from old.amount or new.payment_status is distinct from old.payment_status) then
      raise exception using errcode='23514', message='Проведену оплату абонемента не можна змінити в бронюванні.';
    end if;
    if coalesce(new.amount,0)<=0 and not (
      old.payment_status='не оплачено' and new.amount=0 and exists(
        select 1 from public.subscription_prepayments where subscription_id=old.subscription_id
      )
    ) then
      raise exception using errcode='23514', message='Оплату абонемента не можна обнулити. Нульова сума застосовується до наступних візитів.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists bookings_protect_subscription_payment on public.bookings;
create trigger bookings_protect_subscription_payment before update of amount, subscription_id, payment_status on public.bookings
for each row execute function public.protect_subscription_payment();

create or replace function public.sync_prepaid_subscription_payment() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.subscription_id is not null then
    update public.bookings set amount=0, amount_override=false
      where subscription_id=new.subscription_id and amount>0 and payment_status='не оплачено';
    update public.client_subscriptions set amount=new.amount,
      paid_at=new.payment_date::timestamp at time zone 'Europe/Kyiv'
      where id=new.subscription_id and (amount is distinct from new.amount or paid_at is distinct from new.payment_date::timestamp at time zone 'Europe/Kyiv');
  end if;
  return new;
end $$;

create function public.record_subscription_payment(p_subscription_id uuid, p_amount numeric, p_method text, p_paid_on date)
returns uuid language plpgsql security invoker set search_path = public, pg_temp as $$
declare package public.client_subscriptions%rowtype; receipt public.subscription_prepayments%rowtype; receipt_id uuid;
begin
  select * into package from public.client_subscriptions where id=p_subscription_id for update;
  if not found then raise exception 'Абонемент не знайдено'; end if;
  if p_amount is null or p_amount = 'NaN'::numeric or p_amount <= 0 or p_amount >= 10000000000 or p_amount <> round(p_amount,2)
    or p_method is null or p_method not in ('cash','card') or p_paid_on is null or p_paid_on > (now() at time zone 'Europe/Kyiv')::date then
    raise exception 'Перевірте суму, спосіб і дату оплати';
  end if;
  select * into receipt from public.subscription_prepayments where subscription_id=package.id;
  if found then
    if receipt.amount=p_amount and receipt.payment_method=p_method and receipt.payment_date=p_paid_on then return receipt.id; end if;
    raise exception 'Оплату вже зафіксовано з іншими даними';
  end if;
  -- Avoid lock inversion with another staff member editing the same booking.
  perform 1 from public.bookings where subscription_id=package.id and amount>0 for update nowait;
  insert into public.subscription_prepayments(reference,client_id,subscription_id,plan_type,amount,payment_date,payment_method)
  values ('SUB-' || gen_random_uuid()::text,package.client_id,package.id,package.plan_type,p_amount,p_paid_on,p_method)
  returning id into receipt_id;
  return receipt_id;
end $$;

create function public.activate_subscription(p_subscription_id uuid, p_starts_on date)
returns uuid language plpgsql security invoker set search_path = public, pg_temp as $$
declare package public.client_subscriptions%rowtype; charge public.bookings%rowtype; start_ts timestamptz; end_ts timestamptz;
begin
  select * into package from public.client_subscriptions where id=p_subscription_id for update;
  if not found then raise exception 'Абонемент не знайдено'; end if;
  if p_starts_on is null then raise exception 'Оберіть дату початку'; end if;
  start_ts:=p_starts_on::timestamp at time zone 'Europe/Kyiv';
  end_ts:=(p_starts_on+30)::timestamp at time zone 'Europe/Kyiv';
  if package.status='active' and package.starts_at=start_ts then return package.id; end if;
  if package.status<>'pending' or end_ts<=now() then raise exception 'Перевірте статус абонемента та дату початку'; end if;
  select * into charge from public.bookings where subscription_id=package.id and amount>0 and payment_status in ('оплачено карткою','оплачено готівкою') for update nowait;
  if package.paid_at is null and charge.id is null then raise exception 'Спочатку зафіксуйте оплату абонемента'; end if;
  update public.client_subscriptions set status='active', starts_at=start_ts, expires_at=end_ts, activated_at=now(),
    paid_at=coalesce(package.paid_at,charge.updated_at), amount=coalesce(charge.amount,package.amount) where id=package.id;
  return package.id;
end $$;
revoke all on function public.record_subscription_payment(uuid,numeric,text,date), public.activate_subscription(uuid,date) from public, anon;
grant execute on function public.record_subscription_payment(uuid,numeric,text,date), public.activate_subscription(uuid,date) to authenticated, service_role;

create or replace function public.validate_booking_subscription()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  subscription_row public.client_subscriptions%rowtype;
  expected_format text;
  completed_visits integer;
begin
  if tg_op = 'UPDATE'
    and old.subscription_id is not null
    and new.subscription_id is distinct from old.subscription_id
    and exists (
      select 1
      from public.client_subscriptions
      where id = old.subscription_id
        and status in ('active', 'exhausted')
    ) then
    raise exception 'Активований абонемент не можна відв’язати через редагування бронювання';
  end if;

  if new.subscription_id is null then
    if new.subscription_plan is not null then
      raise exception 'Тип абонемента вказано без прив’язки до абонемента';
    end if;
    return new;
  end if;

  select * into subscription_row
  from public.client_subscriptions
  where id = new.subscription_id
  for update;

  if not found then
    raise exception 'Абонемент не знайдено';
  end if;
  if subscription_row.client_id is distinct from new.client_id then
    raise exception 'Абонемент належить іншій дитині';
  end if;
  if new.subscription_plan is distinct from subscription_row.plan_type then
    raise exception 'Тип бронювання не відповідає абонементу';
  end if;

  expected_format := case subscription_row.plan_type
    when 'hour_1' then 'hour_1'
    when 'hour_3' then 'hour_3'
    when 'half_day' then 'half_day'
    when 'full_day' then 'full_day'
    when 'unlimited_month' then 'full_day'
  end;
  if new.format is distinct from expected_format then
    raise exception 'Формат візиту не відповідає абонементу';
  end if;

  if new.status = 'Завершено' and (
    tg_op = 'INSERT'
    or old.status <> 'Завершено'
    or old.subscription_id is distinct from new.subscription_id
    or old.visit_date is distinct from new.visit_date
  ) then
    if subscription_row.status not in ('active', 'exhausted') or subscription_row.paid_at is null then
      raise exception 'Абонемент не активний';
    end if;
    if new.visit_date > (now() at time zone 'Europe/Kyiv')::date then
      raise exception using errcode='23514', message='Не можна завершити візит майбутньою датою';
    end if;
    if subscription_row.starts_at is null or new.visit_date < (subscription_row.starts_at at time zone 'Europe/Kyiv')::date
      or (subscription_row.expires_at is not null and new.visit_date >= (subscription_row.expires_at at time zone 'Europe/Kyiv')::date) then
      raise exception using errcode='23514', message='Дата візиту поза періодом дії абонемента';
    end if;
    if subscription_row.plan_type <> 'unlimited_month' then
      select count(*)::integer into completed_visits
      from public.bookings
      where subscription_id = new.subscription_id
        and status = 'Завершено'
        and id <> new.id;
      if completed_visits >= coalesce(subscription_row.visits_limit, 0) then
        raise exception 'Абонемент повністю використаний';
      end if;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists bookings_validate_subscription on public.bookings;
create trigger bookings_validate_subscription
before insert or update of status, subscription_id, subscription_plan, format, client_id, visit_date on public.bookings
for each row execute function public.validate_booking_subscription();

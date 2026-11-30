-- A receipt is money received, not a visit and not subscription activation.
create table public.subscription_prepayments (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  client_id uuid not null references public.clients(id) on delete restrict,
  subscription_id uuid unique references public.client_subscriptions(id) on delete restrict,
  plan_type text not null check (plan_type in ('hour_1','hour_3','half_day','full_day','unlimited_month')),
  amount numeric(12,2) not null check (amount > 0),
  payment_date date not null,
  payment_method text not null check (payment_method in ('cash','card')),
  note text,
  created_at timestamptz not null default now()
);
create index subscription_prepayments_date_idx on public.subscription_prepayments(payment_date);
create index subscription_prepayments_client_idx on public.subscription_prepayments(client_id,plan_type) where subscription_id is null;
alter table public.subscription_prepayments enable row level security;
-- This is a single-organisation CRM. Read access follows the existing staff
-- booking/expense policies; financial screens retain their existing visibility rules.
create policy "Staff can read subscription prepayments" on public.subscription_prepayments for select to authenticated using (true);
create policy "Owners can insert subscription prepayments" on public.subscription_prepayments for insert to authenticated
  with check ((select auth.jwt()->>'email') in ('andrew@soloway.local','olena@soloway.local','yulia@soloway.local'));
grant select,insert on public.subscription_prepayments to authenticated;
grant all on public.subscription_prepayments to service_role;

create function public.validate_subscription_prepayment() returns trigger language plpgsql set search_path=public as $$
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
    if not found or package.client_id is distinct from new.client_id or package.plan_type is distinct from new.plan_type or package.amount is distinct from new.amount then
      raise exception 'Передоплата не відповідає абонементу';
    end if;
    if exists(select 1 from public.bookings where subscription_id=new.subscription_id and amount>0) then
      raise exception 'Оплату вже внесено в бронювання. Повторна передоплата заборонена';
    end if;
  end if;
  return new;
end $$;
create trigger subscription_prepayments_validate before insert or update on public.subscription_prepayments
  for each row execute function public.validate_subscription_prepayment();

create function public.sync_prepaid_subscription_payment() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.subscription_id is not null then
    update public.client_subscriptions set paid_at=new.payment_date::timestamp at time zone 'Europe/Kyiv'
      where id=new.subscription_id and paid_at is distinct from new.payment_date::timestamp at time zone 'Europe/Kyiv';
  end if;
  return new;
end $$;
create trigger subscription_prepayments_sync_payment after insert or update of subscription_id on public.subscription_prepayments
  for each row execute function public.sync_prepaid_subscription_payment();

-- Attach an advance for the next package only when that new package is created.
-- Does not activate it and does not alter the old/exhausted package.
create function public.attach_subscription_prepayment() returns trigger language plpgsql security definer set search_path=public as $$
declare receipt public.subscription_prepayments%rowtype;
begin
  select * into receipt from public.subscription_prepayments
    where client_id=new.client_id and plan_type=new.plan_type and subscription_id is null
    order by payment_date,created_at,id limit 1 for update;
  if found then
    if new.status<>'pending' then raise exception 'Новий передплачений пакет спочатку має очікувати активації'; end if;
    update public.client_subscriptions set amount=receipt.amount,
      paid_at=receipt.payment_date::timestamp at time zone 'Europe/Kyiv' where id=new.id;
    update public.subscription_prepayments set subscription_id=new.id where id=receipt.id;
  end if;
  return new;
end $$;
create trigger client_subscriptions_attach_prepayment after insert on public.client_subscriptions
  for each row execute function public.attach_subscription_prepayment();

create function public.guard_prepaid_subscription_booking() returns trigger language plpgsql set search_path=public as $$
declare package_id uuid;
begin
  if new.subscription_id is null then return new; end if;
  -- The same lock as the first-charge trigger serializes concurrent receipts/bookings.
  select id into package_id from public.client_subscriptions where id=new.subscription_id for update;
  if exists(select 1 from public.subscription_prepayments where subscription_id=package_id) and new.amount>0 then
    raise exception 'Абонемент уже оплачений передоплатою. Сума візиту має бути 0 ₴';
  end if;
  return new;
end $$;
create trigger bookings_guard_prepaid_subscription before insert or update of amount,subscription_id on public.bookings
  for each row execute function public.guard_prepaid_subscription_booking();

create or replace function public.ensure_subscription_purchase_before_usage() returns trigger language plpgsql set search_path=public as $$
declare package public.client_subscriptions%rowtype; entering_completed boolean;
begin
  if new.subscription_id is null then return new; end if;
  select * into package from public.client_subscriptions where id=new.subscription_id for update;
  if not found then raise exception 'Абонемент не знайдено'; end if;
  entering_completed:=new.status='Завершено';
  if tg_op='UPDATE' then entering_completed:=entering_completed and (old.status is distinct from 'Завершено' or old.subscription_id is distinct from new.subscription_id); end if;
  if entering_completed and (package.status<>'active' or package.paid_at is null) then
    raise exception using errcode='23514',message='Спочатку підтвердьте оплату та активуйте абонемент, потім завершіть візит.';
  end if;
  if tg_op='INSERT' and package.status='pending' and new.amount=0 and not new.amount_override
    and new.status not in ('Скасовано','Не прийшли')
    and not exists(select 1 from public.subscription_prepayments where subscription_id=package.id)
    and not exists(select 1 from public.bookings where subscription_id=package.id and amount>0) then
    if package.amount<=0 then raise exception 'Вкажіть вартість абонемента перед створенням першого візиту'; end if;
    new.amount:=package.amount;
  end if;
  return new;
end $$;

revoke all on function public.validate_subscription_prepayment() from public,anon,authenticated;
revoke all on function public.attach_subscription_prepayment() from public,anon,authenticated;
revoke all on function public.guard_prepaid_subscription_booking() from public,anon,authenticated;
revoke all on function public.sync_prepaid_subscription_payment() from public,anon,authenticated;

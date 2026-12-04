\set ON_ERROR_STOP on
begin;
set local time zone 'Europe/Kyiv';
-- Support both the legacy lightweight harness and the already migrated full stack.
select to_regclass('public.subscription_prepayments') is null as bootstrap \gset
\if :bootstrap
create function auth.jwt() returns jsonb language sql stable as 'select coalesce(nullif(current_setting(''request.jwt.claims'',true),''''),''{}'')::jsonb';
create role service_role;
\ir ../migrations/20261130134946_subscription_prepayments.sql
\endif
do $$
declare c uuid; s uuid; b uuid; old_s uuid; receipt uuid; v numeric; n integer;
begin
 insert into public.clients(child_name,parent_name) values('PREPAYMENT TEST','TEST') returning id into c;
 insert into public.client_subscriptions(client_id,plan_type,amount,visits_limit) values(c,'hour_3',6480,10) returning id into s;
 insert into public.subscription_prepayments(reference,client_id,subscription_id,plan_type,amount,payment_date,payment_method) values('TEST-1',c,s,'hour_3',6480,'2026-11-29','cash');
 insert into public.bookings(client_id,child_name,parent_name,format,visit_date,visit_time,amount,subscription_id,subscription_plan,status) values(c,'PREPAYMENT TEST','TEST','hour_3',current_date,'10:00',0,s,'hour_3','Нове') returning id into b;
 select amount into v from public.bookings where id=b;
 if v<>0 then raise exception 'First prepaid booking was charged'; end if;
 begin update public.bookings set amount=6480 where id=b; raise exception 'Double charge was accepted'; exception when raise_exception then if sqlerrm='Double charge was accepted' then raise; end if; end;
 begin update public.bookings set status='Завершено' where id=b; raise exception 'Inactive package completion was accepted'; exception when check_violation then null; end;
 update public.client_subscriptions set status='active',paid_at=now(),starts_at=now(),expires_at=now()+interval '30 days' where id=s;
 update public.bookings set status='Завершено' where id=b;
 select visits_used into n from public.client_subscriptions where id=s;
 if n<>1 then raise exception 'Completed prepaid usage wrong'; end if;
 begin insert into public.subscription_prepayments(reference,client_id,subscription_id,plan_type,amount,payment_date,payment_method) values('TEST-2',c,s,'hour_3',6480,current_date,'cash'); raise exception 'Duplicate package receipt accepted'; exception when unique_violation then null; end;
 update public.client_subscriptions set status='exhausted' where id=s;
 old_s:=s;
 insert into public.subscription_prepayments(reference,client_id,plan_type,amount,payment_date,payment_method) values('TEST-3',c,'hour_3',6590,'2026-11-29','card') returning id into receipt;
 insert into public.client_subscriptions(client_id,plan_type,amount,visits_limit,starts_at) values(c,'hour_3',7200,10,now()) returning id into s;
 if not exists(select 1 from public.subscription_prepayments where id=receipt and subscription_id=s) then raise exception 'Future package receipt not attached'; end if;
 if not exists(select 1 from public.client_subscriptions where id=s and amount=6590 and paid_at is not null and status='pending' and activated_at is null and visits_used=0) then raise exception 'Next package wrongly activated/priced'; end if;
 insert into public.bookings(client_id,child_name,parent_name,format,visit_date,visit_time,amount,subscription_id,subscription_plan,status) values(c,'PREPAYMENT TEST','TEST','hour_3',current_date,'11:00',0,s,'hour_3','Нове') returning id into b;
 if (select amount from public.bookings where id=b)<>0 then raise exception 'Next package double charged'; end if;
 if (select sum(amount) from public.subscription_prepayments where client_id=c)<>13070 then raise exception 'Receipt total changed'; end if;
 insert into public.clients(child_name,parent_name) values('ORDINARY TEST','TEST') returning id into c;
 insert into public.client_subscriptions(client_id,plan_type,amount,visits_limit) values(c,'hour_3',7200,10) returning id into s;
 insert into public.bookings(client_id,child_name,parent_name,format,visit_date,visit_time,amount,subscription_id,subscription_plan,status) values(c,'ORDINARY TEST','TEST','hour_3',current_date,'12:00',0,s,'hour_3','Нове') returning id into b;
 if (select amount from public.bookings where id=b)<>7200 then raise exception 'Ordinary first charge was broken'; end if;
 -- A pending quote can be moved into a receipt; a legacy amount already paid cannot.
 update public.bookings set payment_status='оплачено готівкою' where id=b;
 begin insert into public.subscription_prepayments(reference,client_id,subscription_id,plan_type,amount,payment_date,payment_method) values('TEST-4',c,s,'hour_3',7200,current_date,'cash'); raise exception 'Existing charge allowed receipt double counting'; exception when raise_exception then if sqlerrm='Existing charge allowed receipt double counting' then raise; end if; end;
end $$;
set local role authenticated;
do $$ begin
  begin
    insert into public.subscription_prepayments(reference,client_id,plan_type,amount,payment_date,payment_method)
      select 'RLS-DENIED',id,'hour_3',1,current_date,'cash' from public.clients limit 1;
    raise exception 'Staff insert unexpectedly allowed';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
rollback;

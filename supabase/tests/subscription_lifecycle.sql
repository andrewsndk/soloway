-- Full Supabase stack, current migrations. Everything rolls back.
begin;
do $$
declare c uuid; s uuid; b uuid; b2 uuid; receipt uuid; next_receipt uuid; ref uuid:=gen_random_uuid(); next_s uuid; d date:=(now() at time zone 'Europe/Kyiv')::date;
begin
  insert into public.clients(child_name,parent_name) values ('TEST CHILD','TEST CONTACT') returning id into c;
  insert into public.client_subscriptions(client_id,plan_type,amount,visits_limit) values(c,'hour_3',7200,1) returning id into s;
  insert into public.bookings(client_id,child_name,parent_name,format,visit_date,subscription_id,subscription_plan)
    values(c,'TEST CHILD','TEST CONTACT','hour_3',d,s,'hour_3') returning id into b;
  -- Unpaid packages cannot be activated.
  begin
    perform public.activate_subscription(s,d);
    raise exception 'test: unpaid activation unexpectedly accepted';
  exception when raise_exception then if sqlerrm <> 'Спочатку зафіксуйте оплату абонемента' then raise; end if;
  end;
  receipt := public.record_subscription_payment(s,6480,'card',d-1);
  if public.record_subscription_payment(s,6480,'card',d-1)<>receipt then raise exception 'test: retry created a second receipt'; end if;
  begin
    perform public.record_subscription_payment(s,7200,'cash',d);
    raise exception 'test: conflicting payment unexpectedly accepted';
  exception when raise_exception then if sqlerrm <> 'Оплату вже зафіксовано з іншими даними' then raise; end if;
  end;
  if not exists(select 1 from public.client_subscriptions where id=s and status='pending' and starts_at is null and amount=6480 and (paid_at at time zone 'Europe/Kyiv')::date=d-1 and visits_used=0) then raise exception 'test: payment changed activation or used the wrong value'; end if;
  if exists(select 1 from public.bookings where id=b and amount<>0) then raise exception 'test: visit and receipt both charge'; end if;
  begin
    update public.bookings set status='Завершено' where id=b;
    raise exception 'test: paid pending visit was used before activation';
  exception when check_violation then null;
  end;
  perform public.activate_subscription(s,d+1);
  perform public.activate_subscription(s,d+1);
  if not exists(select 1 from public.client_subscriptions where id=s and (starts_at at time zone 'Europe/Kyiv')::date=d+1 and (expires_at at time zone 'Europe/Kyiv')::date=d+31 and amount=6480 and (paid_at at time zone 'Europe/Kyiv')::date=d-1) then raise exception 'test: scheduling changed payment or period'; end if;
  begin
    update public.bookings set status='Завершено' where id=b;
    raise exception 'test: pre-start completion unexpectedly accepted';
  exception when check_violation then if sqlerrm <> 'Дата візиту поза періодом дії абонемента' then raise; end if;
  end;
  -- Advance the start independently of the test clock; synthetic setup only.
  update public.client_subscriptions set starts_at=d::timestamp at time zone 'Europe/Kyiv', expires_at=(d+30)::timestamp at time zone 'Europe/Kyiv' where id=s;
  update public.bookings set status='Завершено' where id=b;
  update public.bookings set status='Завершено' where id=b;
  if not exists(select 1 from public.client_subscriptions where id=s and status='exhausted' and visits_used=1) then raise exception 'test: visited twice or limit not applied'; end if;
  begin
    update public.bookings set visit_date=d-1 where id=b;
    raise exception 'test: already completed visit was moved before start';
  exception when check_violation then null;
  end;
  update public.bookings set status='Не прийшли' where id=b;
  if not exists(select 1 from public.client_subscriptions where id=s and status='active' and visits_used=0) then raise exception 'test: visit was not restored'; end if;
  insert into public.bookings(client_id,child_name,parent_name,format,visit_date,subscription_id,subscription_plan)
    values(c,'TEST CHILD','TEST CONTACT','hour_3',d+1,s,'hour_3') returning id into b2;
  begin
    update public.bookings set status='Завершено' where id=b2;
    raise exception 'test: future visit was consumed';
  exception when check_violation then if sqlerrm <> 'Не можна завершити візит майбутньою датою' then raise; end if;
  end;
  if (select count(*) from public.subscription_prepayments where subscription_id=s)<>1 then raise exception 'test: receipt count mismatch'; end if;
  next_receipt:=public.record_next_subscription_payment(c,'hour_3',6590,'cash',d,ref);
  if public.record_next_subscription_payment(c,'hour_3',6590,'cash',d,ref)<>next_receipt then raise exception 'test: duplicate next-package payment'; end if;
  if not exists(select 1 from public.subscription_prepayments where id=next_receipt and subscription_id is null) then raise exception 'test: next payment attached to current package'; end if;
  if not exists(select 1 from public.client_subscriptions where id=s and status='active' and amount=6480) then raise exception 'test: the current package changed'; end if;
  update public.client_subscriptions set starts_at=(d-31)::timestamp at time zone 'Europe/Kyiv', expires_at=(d-1)::timestamp at time zone 'Europe/Kyiv' where id=s;
  next_s:=public.prepare_subscription(c,'hour_3',7200);
  if next_s=s or public.prepare_subscription(c,'hour_3',7200)<>next_s then raise exception 'test: opening next package failed or created duplicate'; end if;
  if not exists(select 1 from public.client_subscriptions where id=s and status='expired') then raise exception 'test: expired package still blocks renewal'; end if;
  if not exists(select 1 from public.client_subscriptions where id=next_s and status='pending' and starts_at is null and amount=6590 and paid_at is not null) then raise exception 'test: renewal lost payment or activated automatically'; end if;
  if not exists(select 1 from public.subscription_prepayments where id=next_receipt and subscription_id=next_s) then raise exception 'test: advance not attached to next package'; end if;

end $$;
rollback;

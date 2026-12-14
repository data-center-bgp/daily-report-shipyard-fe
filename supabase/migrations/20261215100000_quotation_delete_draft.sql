-- Deleting a quotation that is still a draft.
--
-- Work details are often updated one at a time and some get cancelled, so PPIC
-- needs to throw a draft away and start again. An issued quotation stays locked:
-- only a draft can be deleted.
--
-- A draft that is a revision (revision_no > 0) replaced an issued quotation when
-- it was created. Deleting it puts that issued quotation back as the current one,
-- otherwise the work order would be left with no active quotation.
--
-- Deleting is a soft delete (deleted_at), like the rest of the app, and goes only
-- through delete_quotation_draft(): the guard below refuses a direct change of
-- deleted_at from the app, so the previous revision cannot be forgotten.

create or replace function daily_report_shipyard.quotations_guard()
returns trigger
language plpgsql
as $$
begin
  -- Direct SQL (migrations, maintenance) has no signed-in user and is left alone.
  if auth.uid() is null or current_setting('app.quotation_rpc', true) = 'on' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'DRAFT' or new.revision_no <> 0
       or new.issued_at is not null or new.issued_by is not null
       or new.deleted_at is not null then
      raise exception 'A new quotation must start as a draft';
    end if;
  else
    if new.status is distinct from old.status
       or new.revision_no is distinct from old.revision_no
       or new.issued_at is distinct from old.issued_at
       or new.issued_by is distinct from old.issued_by
       or new.work_order_id is distinct from old.work_order_id
       or new.user_id is distinct from old.user_id then
      raise exception 'A quotation is issued or revised through the Issue and New revision actions';
    end if;
    if new.deleted_at is distinct from old.deleted_at then
      raise exception 'A draft quotation is deleted through the Delete draft action';
    end if;
  end if;
  return new;
end;
$$;

-- Returns the id of the issued quotation that became current again (the draft
-- was a revision), or null when the draft was the first version.
create or replace function daily_report_shipyard.delete_quotation_draft(p_quotation_id bigint)
returns bigint
language plpgsql
security definer
set search_path = daily_report_shipyard, public
as $$
declare
  v_q quotations%rowtype;
  v_caller bigint := quotation_caller_id();
  v_prev bigint;
begin
  if admin_caller_role() not in ('PPIC', 'MASTER') then
    raise exception 'Access denied: PPIC or MASTER role required';
  end if;

  select * into v_q from quotations where id = p_quotation_id and deleted_at is null for update;
  if not found then
    raise exception 'Quotation not found';
  end if;
  if v_q.status <> 'DRAFT' then
    raise exception 'Only a draft quotation can be deleted. An issued quotation is locked';
  end if;

  perform set_config('app.quotation_rpc', 'on', true);

  update quotation_lines
     set deleted_at = now(), updated_by = v_caller
   where quotation_id = p_quotation_id and deleted_at is null;

  -- The draft goes first, so its number is free when the issued one comes back.
  update quotations
     set deleted_at = now(), updated_by = v_caller
   where id = p_quotation_id;

  if v_q.revision_no > 0 then
    select id into v_prev
      from quotations
     where work_order_id = v_q.work_order_id
       and revision_no = v_q.revision_no - 1
       and status = 'SUPERSEDED'
       and deleted_at is null
     for update;
    if v_prev is not null then
      update quotations set status = 'ISSUED', updated_by = v_caller where id = v_prev;
    end if;
  end if;

  perform set_config('app.quotation_rpc', 'off', true);
  return v_prev;
end;
$$;

grant execute on function daily_report_shipyard.delete_quotation_draft(bigint) to authenticated;

-- ============================================================================
-- Quotation: general service lines.
--
-- The quotation form PPIC works from has a "General Service Docking" block
-- (docking and undocking, tug assistance, shore power, security, and so on)
-- next to the work. Those are not work details, so a quotation line can now be
-- either a work detail or a general service type, never both and never neither.
--
-- Target schema: daily_report_shipyard. Existing lines all have a work detail,
-- so they stay valid. Nothing else about issuing or locking changes.
-- ============================================================================

set search_path = daily_report_shipyard, public;

alter table quotation_lines alter column work_details_id drop not null;

alter table quotation_lines
  add column if not exists service_type_id bigint references general_service_types(id);

alter table quotation_lines
  add constraint quotation_lines_one_source
  check ((work_details_id is null) <> (service_type_id is null));

create index if not exists quotation_lines_service_type_idx
  on quotation_lines (service_type_id)
  where service_type_id is not null and deleted_at is null;

-- A new revision keeps the general service lines. Only work detail lines are
-- checked against the live work detail, so cancelled ones are left out.
create or replace function revise_quotation(p_quotation_id bigint)
returns bigint
language plpgsql
security definer
set search_path = daily_report_shipyard, public
as $$
declare
  v_q quotations%rowtype;
  v_caller bigint := quotation_caller_id();
  v_new_id bigint;
begin
  if admin_caller_role() not in ('PPIC', 'MASTER') then
    raise exception 'Access denied: PPIC or MASTER role required';
  end if;

  select * into v_q from quotations where id = p_quotation_id and deleted_at is null for update;
  if not found then
    raise exception 'Quotation not found';
  end if;
  if v_q.status <> 'ISSUED' then
    raise exception 'Only an issued quotation can be revised';
  end if;

  perform set_config('app.quotation_rpc', 'on', true);

  update quotations set status = 'SUPERSEDED', updated_by = v_caller where id = p_quotation_id;

  insert into quotations (
    work_order_id, revision_no, status, quotation_number, quotation_date, place,
    dock_time, type_of_work, vessel_class, year_built, length_overall,
    breadth_moulded, depth_moulded, owner_name, owner_address, attn, mobile,
    phone, email, cc, terms, user_id, updated_by
  )
  values (
    v_q.work_order_id, v_q.revision_no + 1, 'DRAFT', v_q.quotation_number, v_q.quotation_date, v_q.place,
    v_q.dock_time, v_q.type_of_work, v_q.vessel_class, v_q.year_built, v_q.length_overall,
    v_q.breadth_moulded, v_q.depth_moulded, v_q.owner_name, v_q.owner_address, v_q.attn, v_q.mobile,
    v_q.phone, v_q.email, v_q.cc, v_q.terms, v_caller, v_caller
  )
  returning id into v_new_id;

  insert into quotation_lines (
    quotation_id, work_details_id, service_type_id, description, quantity, uom,
    unit_price, remarks, sort_order, updated_by
  )
  select v_new_id, l.work_details_id, l.service_type_id, l.description, l.quantity, l.uom,
         l.unit_price, l.remarks, l.sort_order, v_caller
    from quotation_lines l
    left join work_details wd on wd.id = l.work_details_id
   where l.quotation_id = p_quotation_id
     and l.deleted_at is null
     and (
       l.service_type_id is not null
       or (wd.deleted_at is null and wd.cancelled_at is null)
     );

  perform set_config('app.quotation_rpc', 'off', true);
  return v_new_id;
end;
$$;

grant execute on function revise_quotation(bigint) to authenticated;

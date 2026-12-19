-- Privacy-conscious traffic and product analytics for Bot Paneleiro.
-- Safe to run more than once in the Supabase SQL Editor.

create table if not exists public.store_analytics_events (
  id bigint generated always as identity primary key,
  event_type text not null check (event_type in ('store_visit', 'product_view', 'product_click')),
  session_id uuid not null,
  product_id uuid,
  created_at timestamptz not null default now(),
  constraint store_analytics_event_target_check check (
    (event_type = 'store_visit' and product_id is null)
    or (event_type in ('product_view', 'product_click') and product_id is not null)
  )
);

create index if not exists store_analytics_created_at_idx
  on public.store_analytics_events (created_at desc);

create index if not exists store_analytics_product_created_idx
  on public.store_analytics_events (product_id, created_at desc)
  where product_id is not null;

create unique index if not exists store_analytics_one_visit_per_session_idx
  on public.store_analytics_events (session_id)
  where event_type = 'store_visit';

create unique index if not exists store_analytics_one_product_view_per_session_idx
  on public.store_analytics_events (session_id, product_id)
  where event_type = 'product_view';

create unique index if not exists store_analytics_one_product_click_per_session_idx
  on public.store_analytics_events (session_id, product_id)
  where event_type = 'product_click';

alter table public.store_analytics_events enable row level security;
revoke all privileges on table public.store_analytics_events from public, anon, authenticated;

create or replace function public.record_store_event(
  p_event_type text,
  p_session_id uuid,
  p_product_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_session_id is null then
    raise exception 'A session identifier is required.' using errcode = '22023';
  end if;

  if p_event_type = 'store_visit' then
    if p_product_id is not null then
      raise exception 'A store visit cannot have a product identifier.' using errcode = '22023';
    end if;
  elsif p_event_type in ('product_view', 'product_click') then
    if p_product_id is null or not exists (
      select 1 from public.products
      where id = p_product_id and is_published is true
    ) then
      return;
    end if;
  else
    raise exception 'Unsupported analytics event.' using errcode = '22023';
  end if;

  insert into public.store_analytics_events (event_type, session_id, product_id)
  values (p_event_type, p_session_id, p_product_id)
  on conflict do nothing;
end;
$$;

revoke all on function public.record_store_event(text, uuid, uuid) from public;
grant execute on function public.record_store_event(text, uuid, uuid) to anon, authenticated;

create or replace function public.get_store_analytics(p_days integer default 7)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_days integer := coalesce(p_days, 7);
  v_today date := (timezone('UTC', now()))::date;
  v_start_date date;
  v_start_at timestamptz;
  v_today_start timestamptz;
  v_visits bigint;
  v_today_visits bigint;
  v_product_views bigint;
  v_product_clicks bigint;
  v_active_products bigint;
  v_daily jsonb;
  v_top_products jsonb;
begin
  if v_days < 1 or v_days > 30 then
    raise exception 'The reporting period must be between 1 and 30 days.' using errcode = '22023';
  end if;

  if (select auth.uid()) is null
    or not (select public.is_store_admin())
    or coalesce((select auth.jwt() ->> 'aal'), '') <> 'aal2' then
    raise exception 'Administrator access with MFA is required.' using errcode = '42501';
  end if;

  v_start_date := v_today - (v_days - 1);
  v_start_at := v_start_date::timestamp at time zone 'UTC';
  v_today_start := v_today::timestamp at time zone 'UTC';

  select
    count(*) filter (where event_type = 'store_visit'),
    count(*) filter (where event_type = 'product_view'),
    count(*) filter (where event_type = 'product_click')
  into v_visits, v_product_views, v_product_clicks
  from public.store_analytics_events
  where created_at >= v_start_at;

  select count(*)
  into v_today_visits
  from public.store_analytics_events
  where event_type = 'store_visit' and created_at >= v_today_start;

  select count(*)
  into v_active_products
  from public.products
  where is_published is true;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'date', to_char(d.metric_date, 'YYYY-MM-DD'),
        'visits', d.visits,
        'productViews', d.product_views,
        'productClicks', d.product_clicks
      ) order by d.metric_date
    ),
    '[]'::jsonb
  )
  into v_daily
  from (
    select
      series.day_start::date as metric_date,
      stats.visits,
      stats.product_views,
      stats.product_clicks
    from generate_series(
      v_start_date::timestamp,
      v_today::timestamp,
      interval '1 day'
    ) as series(day_start)
    cross join lateral (
      select
        count(*) filter (where e.event_type = 'store_visit') as visits,
        count(*) filter (where e.event_type = 'product_view') as product_views,
        count(*) filter (where e.event_type = 'product_click') as product_clicks
      from public.store_analytics_events as e
      where e.created_at >= (series.day_start at time zone 'UTC')
        and e.created_at < ((series.day_start + interval '1 day') at time zone 'UTC')
    ) as stats
  ) as d;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', ranked.id,
        'name', ranked.name,
        'views', ranked.views,
        'clicks', ranked.clicks
      ) order by ranked.views desc, ranked.clicks desc, ranked.name
    ),
    '[]'::jsonb
  )
  into v_top_products
  from (
    select
      p.id,
      p.name,
      count(e.id) filter (where e.event_type = 'product_view') as views,
      count(e.id) filter (where e.event_type = 'product_click') as clicks
    from public.products as p
    left join public.store_analytics_events as e
      on e.product_id = p.id and e.created_at >= v_start_at
    where p.is_published is true
    group by p.id, p.name
    order by views desc, clicks desc, p.name
    limit 5
  ) as ranked;

  return jsonb_build_object(
    'periodDays', v_days,
    'visits', v_visits,
    'todayVisits', v_today_visits,
    'productViews', v_product_views,
    'productClicks', v_product_clicks,
    'activeProducts', v_active_products,
    'daily', v_daily,
    'topProducts', v_top_products
  );
end;
$$;

revoke all on function public.get_store_analytics(integer) from public;
grant execute on function public.get_store_analytics(integer) to authenticated;

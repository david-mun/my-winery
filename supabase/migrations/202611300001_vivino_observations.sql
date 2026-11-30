-- One current selected-page observation per private wine. Imported/manual history stays intact.
alter table public.external_ratings add column if not exists is_selected_reference boolean not null default false;
create unique index if not exists external_ratings_selected_reference
  on public.external_ratings(owner_id,wine_id) where is_selected_reference;

create or replace function private.sync_selected_vivino(p_wine uuid,p_url text,p_observation jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare owner uuid:=auth.uid(); chosen_score numeric; chosen_date date;
begin
  if not private.is_active_member() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  perform 1 from public.wines where id=p_wine and owner_id=owner for update;
  if not found then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if p_url is null then
    if p_observation is not null and p_observation<>'null'::jsonb then raise exception 'INVALID_VIVINO_OBSERVATION'; end if;
    delete from public.external_ratings where owner_id=owner and wine_id=p_wine and is_selected_reference;
    return;
  end if;
  if p_url !~ '^https://www[.]vivino[.]com/w/[1-9][0-9]{0,14}$' then raise exception 'INVALID_VIVINO_URL'; end if;
  if p_observation is null or p_observation='null'::jsonb then
    -- Older clients and unrelated edits must not erase an already observed score.
    if exists(select from public.external_ratings where owner_id=owner and wine_id=p_wine and is_selected_reference and source_url=p_url) then return; end if;
  else
    if jsonb_typeof(p_observation)<>'object' or not (p_observation ?& array['source_url','score','checked_on'])
      or (p_observation-array['source_url','score','checked_on'])<>'{}'::jsonb
      or p_observation->>'source_url' is distinct from p_url
      or jsonb_typeof(p_observation->'score') not in ('number','null')
      or jsonb_typeof(p_observation->'checked_on') not in ('string','null')
    then raise exception 'INVALID_VIVINO_OBSERVATION'; end if;
    chosen_score:=(p_observation->>'score')::numeric;
    if chosen_score<0 or chosen_score>5 or chosen_score*10<>trunc(chosen_score*10) then raise exception 'INVALID_VIVINO_SCORE'; end if;
    if p_observation->>'checked_on' is not null then
      if p_observation->>'checked_on' !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'INVALID_OBSERVATION_DATE'; end if;
      chosen_date:=(p_observation->>'checked_on')::date;
      if chosen_date>(now() at time zone 'Asia/Seoul')::date then raise exception 'INVALID_OBSERVATION_DATE'; end if;
    end if;
    if (chosen_score is null)<>(chosen_date is null) then raise exception 'INVALID_VIVINO_OBSERVATION'; end if;
  end if;
  insert into public.external_ratings(owner_id,wine_id,source,score,rating_scope,vintage_label,checked_on,source_url,verification_status,notes,is_selected_reference)
  values(owner,p_wine,'vivino',chosen_score,'UNKNOWN','UNKNOWN',chosen_date,p_url,'unverified',
    case when chosen_score is null then '선택한 상품 링크 · 평점 미확인' else '선택한 Vivino 상품의 확인 평점 · 빈티지 범위 미확인' end,true)
  on conflict(owner_id,wine_id) where is_selected_reference do update set
    source='vivino',score=excluded.score,rating_scope='UNKNOWN',vintage_label='UNKNOWN',
    checked_on=excluded.checked_on,source_url=excluded.source_url,verification_status='unverified',notes=excluded.notes;
end $$;
revoke all on function private.sync_selected_vivino(uuid,text,jsonb) from public,anon,authenticated;

create or replace function public.save_wine_with_observation(payload jsonb,target uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare owner uuid:=auth.uid(); v public.wines; key text; field text; resolved uuid;
begin
  if not private.is_active_member() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if jsonb_typeof(payload) is distinct from 'object' or
    (payload-array['name_ko','name_original','producer','wine_type','grape','country','region','description','vivino_url','vivino_observation'])<>'{}'::jsonb
  then raise exception 'INVALID_WINE'; end if;
  if target is not null then
    select * into v from public.wines where id=target and owner_id=owner for update;
    if not found then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  end if;
  foreach field in array array['name_ko','name_original','producer','wine_type','grape','country','region','description','vivino_url'] loop
    if payload ? field and jsonb_typeof(payload->field) not in ('string','null') then raise exception 'INVALID_WINE'; end if;
    if field not in ('description','vivino_url') and length(payload->>field)>200 then raise exception 'INVALID_WINE'; end if;
  end loop;
  v:=jsonb_populate_record(v,payload-'vivino_observation');
  if v.name_ko is null or length(btrim(v.name_ko)) not between 1 and 200 or length(v.description)>5000 or v.wine_type is null then raise exception 'INVALID_WINE'; end if;
  key:=lower(regexp_replace(btrim(normalize(v.name_ko,NFKC)),'\s+',' ','g'))||'|'||lower(regexp_replace(btrim(normalize(coalesce(v.producer,''),NFKC)),'\s+',' ','g'));
  if target is null then
    insert into public.wines(owner_id,identity_key,name_ko,name_original,producer,wine_type,grape,country,region,description,vivino_url)
    values(owner,key,btrim(v.name_ko),v.name_original,v.producer,v.wine_type,v.grape,v.country,v.region,v.description,v.vivino_url) returning id into resolved;
  else
    update public.wines set identity_key=key,name_ko=btrim(v.name_ko),name_original=v.name_original,producer=v.producer,
      wine_type=v.wine_type,grape=v.grape,country=v.country,region=v.region,description=v.description,vivino_url=v.vivino_url
      where id=target and owner_id=owner returning id into resolved;
  end if;
  if payload ? 'vivino_url' or payload ? 'vivino_observation' then
    perform private.sync_selected_vivino(resolved,v.vivino_url,payload->'vivino_observation');
  end if;
  return jsonb_build_object('id',resolved);
end $$;
revoke all on function public.save_wine_with_observation(jsonb,uuid) from public,anon;
grant execute on function public.save_wine_with_observation(jsonb,uuid) to authenticated,service_role;

create or replace function public.save_receipt_targets(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  owner uuid := auth.uid(); item jsonb; bottle jsonb; i int; j int;
  rid uuid; resolved uuid; wine_name text; maker text; wine_key text; summary text; original_name text; detail_key text; selected_type text;
begin
  if not private.is_active_member() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if jsonb_typeof(payload->'lines') is distinct from 'array' or jsonb_array_length(payload->'lines') not between 1 and 100
  then raise exception 'INVALID_RECEIPT'; end if;
  for i in 0 .. jsonb_array_length(payload->'lines')-1 loop
    item := payload->'lines'->i;
    if jsonb_typeof(item->'wines') is distinct from 'array' or jsonb_array_length(item->'wines') not between 1 and 100
    then raise exception 'INVALID_LINE'; end if;
    for j in 0 .. jsonb_array_length(item->'wines')-1 loop
      bottle := item->'wines'->j;
      -- Optional vintages normalize before the private receipt validator.
      bottle := jsonb_set(bottle,'{vintage_label}',to_jsonb(coalesce(nullif(btrim(bottle->>'vintage_label'),''),'UNKNOWN')));
      payload := jsonb_set(payload,array['lines',i::text,'wines',j::text],bottle);
      if bottle ? 'vivino_url' and jsonb_typeof(bottle->'vivino_url') <> 'null' and
        (jsonb_typeof(bottle->'vivino_url') <> 'string' or
         (bottle->>'vivino_url') !~ '^https://www[.]vivino[.]com/w/[1-9][0-9]{0,14}$')
      then raise exception 'INVALID_VIVINO_URL'; end if;
      if bottle ? 'vivino_observation' and bottle->>'vivino_url' is null then raise exception 'INVALID_VIVINO_OBSERVATION'; end if;
      if bottle ? 'description' and jsonb_typeof(bottle->'description') not in ('string','null') then
        raise exception 'INVALID_WINE_DESCRIPTION';
      end if;
      summary := nullif(btrim(bottle->>'description'),'');
      if length(summary)>5000 then raise exception 'INVALID_WINE_DESCRIPTION'; end if;
      if bottle ? 'name_original' and jsonb_typeof(bottle->'name_original') not in ('string','null') then
        raise exception 'INVALID_WINE_NAME';
      end if;
      original_name := nullif(btrim(bottle->>'name_original'),'');
      if length(original_name)>200 then raise exception 'INVALID_WINE_NAME'; end if;
      foreach detail_key in array array['country','region','grape'] loop
        if bottle ? detail_key and (jsonb_typeof(bottle->detail_key) not in ('string','null') or length(btrim(bottle->>detail_key))>200)
        then raise exception 'INVALID_WINE_DETAILS'; end if;
      end loop;
      if bottle ? 'wine_type' and jsonb_typeof(bottle->'wine_type') <> 'string' then raise exception 'INVALID_WINE_TYPE'; end if;
      selected_type := coalesce(bottle->>'wine_type','other');
      if selected_type not in ('red','white','sparkling','rose','dessert','fortified','other') then raise exception 'INVALID_WINE_TYPE'; end if;
      if bottle->>'wine_id' is not null then continue; end if;
      wine_name := btrim(coalesce(bottle->>'wine_name', item->>'raw_label'));
      maker := nullif(btrim(bottle->>'producer'),'');
      if wine_name is null or length(wine_name) not between 1 and 300 or length(maker)>200 then raise exception 'INVALID_WINE_NAME'; end if;
      wine_key := lower(regexp_replace(btrim(normalize(wine_name,NFKC)), '\s+', ' ', 'g')) || '|' ||
                  lower(regexp_replace(btrim(normalize(coalesce(maker,''),NFKC)), '\s+', ' ', 'g'));
      -- A previously imported wine often has no producer. Reuse that unique
      -- same-name record before creating a second card for a catalogue pick.
      select id into resolved from public.wines where owner_id=owner and identity_key=wine_key;
      if resolved is null then
        select case when count(*)=1 then (array_agg(id))[1] end into resolved from public.wines
        where owner_id=owner and (maker is null or producer is null)
          and lower(regexp_replace(btrim(normalize(name_ko,NFKC)), '\s+', ' ', 'g'))
              = lower(regexp_replace(btrim(normalize(wine_name,NFKC)), '\s+', ' ', 'g'));
      end if;
      if resolved is null then
      insert into public.wines(owner_id,identity_key,name_ko,producer,wine_type,description,name_original,country,region,grape)
      values(owner,wine_key,wine_name,maker,selected_type,summary,original_name,
        nullif(btrim(bottle->>'country'),''),nullif(btrim(bottle->>'region'),''),nullif(btrim(bottle->>'grape'),''))
      on conflict(owner_id,identity_key) do nothing returning id into resolved;
      if resolved is null then
        select id into strict resolved from public.wines where owner_id=owner and identity_key=wine_key;
      end if;
      end if;
      payload := jsonb_set(payload,array['lines',i::text,'wines',j::text,'wine_id'],to_jsonb(resolved));
    end loop;
  end loop;
  rid := private.save_receipt_for(owner,payload - 'source_key');
  -- Receipt validation has now checked all referenced wine owners. Only an explicit
  -- non-null selection changes the reference; skipping never clears an existing link.
  for item in select value from jsonb_array_elements(payload->'lines') loop
    for bottle in select value from jsonb_array_elements(item->'wines') loop
      if bottle->>'vivino_url' is not null then
        update public.wines set vivino_url=bottle->>'vivino_url'
        where id=(bottle->>'wine_id')::uuid and owner_id=owner;
        perform private.sync_selected_vivino((bottle->>'wine_id')::uuid,bottle->>'vivino_url',bottle->'vivino_observation');
      end if;
    end loop;
  end loop;
  return jsonb_build_object('id',rid,'targets',
    (select jsonb_agg(jsonb_path_query_array(line,'$.wines[*].wine_id') order by ord)
     from jsonb_array_elements(payload->'lines') with ordinality as lines(line,ord)));
end $$;

revoke all on function public.save_receipt_targets(jsonb) from public,anon,authenticated;
grant execute on function public.save_receipt_targets(jsonb) to authenticated,service_role;

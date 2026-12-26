create or replace function public.get_facidra_map_graph(p_id text)
returns jsonb language sql stable security invoker set search_path = '' as $$
 with t as materialized (
   select id,user_id,updated_at,data->'rootId' as root_id,data->'people' as people
   from public.family_trees where id=p_id and user_id=(select auth.uid())
 )
 select jsonb_build_object('id',t.id,'user_id',t.user_id,'updated_at',t.updated_at,'data',jsonb_build_object(
   'rootId',t.root_id,'people',coalesce((
     select jsonb_object_agg(p.key,jsonb_build_object(
       'id',p.value->'id','birth',p.value->'birth','death',p.value->'death',
       'birthPlace',p.value->'birthPlace','deathPlace',p.value->'deathPlace',
       'marriage',p.value->'marriage','marriagePlace',p.value->'marriagePlace',
       'partnerships',p.value->'partnerships','fatherId',p.value->'fatherId',
       'motherId',p.value->'motherId','siblingIds',p.value->'siblingIds','spouseIds',p.value->'spouseIds',
       'mapLocations',p.value->'mapLocations'
     )) from jsonb_each(case when jsonb_typeof(t.people)='object' then t.people else '{}'::jsonb end) p
   ),'{}'::jsonb)
 )) from t
$$;
revoke all on function public.get_facidra_map_graph(text) from public, anon, authenticated;
grant execute on function public.get_facidra_map_graph(text) to authenticated;
alter function public.get_facidra_map_graph(text) set statement_timeout='20s';
alter function public.get_facidra_map_input(text) set statement_timeout='25s';
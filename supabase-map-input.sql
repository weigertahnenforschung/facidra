create or replace function public.get_facidra_map_input(p_id text)
returns jsonb language sql stable security invoker set search_path = '' as $$
 select jsonb_build_object('id',t.id,'user_id',t.user_id,'data',jsonb_build_object(
   'rootId',t.data->'rootId','people',coalesce((
     select jsonb_object_agg(p.key,jsonb_build_object(
       'id',p.value->'id','birth',p.value->'birth','death',p.value->'death',
       'birthPlace',p.value->'birthPlace','deathPlace',p.value->'deathPlace',
       'marriage',p.value->'marriage','marriagePlace',p.value->'marriagePlace',
       'partnerships',p.value->'partnerships','fatherId',p.value->'fatherId',
       'motherId',p.value->'motherId','siblingIds',p.value->'siblingIds','spouseIds',p.value->'spouseIds',
       'mapLocations',p.value->'mapLocations','mapResults',coalesce((
         select jsonb_object_agg(m.key,jsonb_build_object('raw',m.value->'raw','date',m.value->'date','result',m.value->'result'))
         from jsonb_each(case when jsonb_typeof(p.value->'mapResults')='object' then p.value->'mapResults' else '{}'::jsonb end) m
       ),'{}'::jsonb)
     )) from jsonb_each(case when jsonb_typeof(t.data->'people')='object' then t.data->'people' else '{}'::jsonb end) p
   ),'{}'::jsonb)
 )) from public.family_trees t where t.id=p_id and t.user_id=(select auth.uid())
$$;
revoke all on function public.get_facidra_map_input(text) from public, anon, authenticated;
grant execute on function public.get_facidra_map_input(text) to authenticated;
alter function public.save_facidra_tree_v2(text,text,integer,timestamptz,jsonb,timestamptz) set statement_timeout='25s';
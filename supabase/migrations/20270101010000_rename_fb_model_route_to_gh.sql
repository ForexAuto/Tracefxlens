-- Rename the Gemini Helium model attribution from FB to GH.
begin;
alter table public.signal_history drop constraint if exists signal_history_model_route_check;
alter table public.trace_journal drop constraint if exists trace_journal_model_route_check;
update public.signal_history set model_route = 'GH' where model_route = 'FB';
update public.trace_journal
set model_route = 'GH',
    payload = case when jsonb_typeof(payload) = 'object' and payload->>'modelRoute' = 'FB'
      then jsonb_set(payload, '{modelRoute}', '"GH"'::jsonb, true) else payload end
where model_route = 'FB' or (jsonb_typeof(payload) = 'object' and payload->>'modelRoute' = 'FB');
update public.news_predictions
set prediction_json = jsonb_set(prediction_json, '{modelCode}', '"GH"'::jsonb, true)
where prediction_json->>'modelCode' = 'FB';
alter table public.signal_history add constraint signal_history_model_route_check
check (model_route is null or model_route in ('GS', 'GA', 'GH', 'GM', 'HY', 'QW', 'QM'));
alter table public.trace_journal add constraint trace_journal_model_route_check
check (model_route in ('GS', 'GA', 'GH', 'GM', 'HY', 'NV1', 'NV2', 'QW', 'QM', 'UNRECORDED'));
commit;
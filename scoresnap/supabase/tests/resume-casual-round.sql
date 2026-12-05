-- Exercise the owner RPCs against actual score events, public tokens and SQL roles.
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.resume_assert(ok boolean,label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'resume test: %',label; END IF; END $$;
CREATE OR REPLACE FUNCTION pg_temp.denied_resume(statement text,code text,reason text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE statement; EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE=code AND SQLERRM=reason THEN RETURN; END IF; RAISE;
  END;
  RAISE EXCEPTION 'expected % for %',reason,statement;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.resume_assert(boolean,text),pg_temp.denied_resume(text,text,text) TO authenticated,anon;
SELECT gen_random_uuid() AS owner,gen_random_uuid() AS other,gen_random_uuid() AS ordinary,
       gen_random_uuid() AS tournament,gen_random_uuid() AS formal,gen_random_uuid() AS empty_card,
       gen_random_uuid() AS player,gen_random_uuid() AS legacy \gset
INSERT INTO auth.users(id) VALUES(:'owner'),(:'other');
INSERT INTO public.contests(id,owner_id,name,course,protocol,sync_enabled,invite_code,event_kind,is_tournament,status) VALUES
(:'ordinary',:'owner','Regular','{}',1,true,'RSMEAA','ordinary',false,'active'),
(:'tournament',:'owner','Event','{}',1,true,'RSMEAB','tournament',true,'active'),
(:'formal',:'owner','Finalized','{}',1,true,'RSMEAC','ordinary',false,'completed'),
(:'empty_card',:'owner','Empty','{}',1,true,'RSMEAD','ordinary',false,'active'),
(:'legacy',:'owner','Unknown','{}',1,true,'RSMEAE',NULL,false,'active');
INSERT INTO public.contest_players(id,contest_id,name) VALUES(:'player',:'ordinary','Ari');
INSERT INTO public.contest_memberships(contest_id,user_id,role,status) VALUES(:'ordinary',:'other','scorer','approved');
SELECT pg_temp.resume_assert(NOT has_function_privilege('anon','public.resume_casual_round(uuid,timestamptz,bigint)','EXECUTE')
 AND NOT has_function_privilege('authenticated','public.resume_early_record(uuid,timestamptz,timestamptz)','EXECUTE'),'private write helpers');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'owner','role','authenticated','is_anonymous',false)::text,true);
SELECT pg_temp.resume_assert(public.sync_capabilities(:'ordinary')->'can_resume_early_end'='true','reversible end negotiated');
SELECT '{"eventKind":"ordinary","completed":false,"players":[{"displayName":"Ari","scores":[0,3,0],"total":3,"toPar":-1}],"games":[]}'::jsonb AS card \gset
SELECT public.publish_shared_round(:'ordinary',:'card');
SELECT public.create_share_link(:'ordinary') AS mirror_link \gset
SELECT public.publish_shared_round('undo-watch',:'card');
SELECT public.create_share_link('undo-watch') AS watch_link \gset
SELECT public.write_score(:'ordinary',NULL,:'player',5,'set',6,0,gen_random_uuid(),'before-end');
SELECT public.end_resumable_casual_round(:'ordinary',1) AS closed \gset
SELECT public.end_resumable_published_round('undo-watch',:'card') AS watch_closed \gset
SELECT :'closed'::jsonb->>'ended_at' AS closed_at,(:'closed'::jsonb->>'revision')::bigint AS closed_revision,
       :'watch_closed'::jsonb->>'ended_at' AS watch_at \gset
SELECT pg_temp.denied_resume(format('SELECT public.resume_casual_round(%L,%L,0)',:'tournament',:'closed_at'),'55000','ORDINARY_ROUND_REQUIRED');
SELECT pg_temp.denied_resume(format('SELECT public.resume_casual_round(%L,%L,0)',:'legacy',:'closed_at'),'55000','ORDINARY_ROUND_REQUIRED');
SELECT pg_temp.denied_resume(format('SELECT public.resume_casual_round(%L,%L,0)',:'formal',:'closed_at'),'40001','EARLY_END_CONFLICT');
SELECT pg_temp.denied_resume(format('SELECT public.resume_casual_round(%L,%L,0)',:'ordinary',:'closed_at'),'40001','REVISION_CONFLICT');
SELECT pg_temp.denied_resume(format('SELECT public.resume_published_round(%L,%L)',:'ordinary',:'closed_at'),'55000','ENROLLED_ROUND_REQUIRED');
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'other','role','authenticated','is_anonymous',false)::text,true);
SELECT pg_temp.denied_resume(format('SELECT public.resume_casual_round(%L,%L,%s)',:'ordinary',:'closed_at',:'closed_revision'),'42501','HOST_REQUIRED');
SELECT pg_temp.denied_resume(format('SELECT public.resume_published_round(%L,%L)','undo-watch',:'watch_at'),'42501','HOST_REQUIRED');
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'owner','role','authenticated','is_anonymous',true)::text,true);
SELECT pg_temp.denied_resume(format('SELECT public.resume_casual_round(%L,%L,%s)',:'ordinary',:'closed_at',:'closed_revision'),'42501','HOST_REQUIRED');
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'owner','role','authenticated','is_anonymous',false)::text,true);
SELECT public.resume_casual_round(:'ordinary',:'closed_at',:'closed_revision') AS resumed \gset
SELECT pg_temp.resume_assert(public.resume_casual_round(:'ordinary',:'closed_at',:'closed_revision')=:'resumed'::jsonb,'replay with pre-resume revision');
SELECT pg_temp.resume_assert(:'resumed'::jsonb->>'status'='active' AND (:'resumed'::jsonb->>'previous_ended_at')::timestamptz=:'closed_at'::timestamptz,'one confirmed open generation');
SELECT public.fetch_snapshot(:'ordinary') AS snapshot \gset
SELECT pg_temp.resume_assert(:'snapshot'::jsonb->'completed'='false' AND :'snapshot'::jsonb#>'{capabilities,ended_early_at}'='null'
 AND :'snapshot'::jsonb#>>'{capabilities,resumed_at}'=:'resumed'::jsonb->>'resumed_at'
 AND :'snapshot'::jsonb#>>'{rounds,0,players,0,cells,4,strokes}'='6'
 AND :'snapshot'::jsonb#>'{rounds,0,players,0,cells,5,strokes}'='null','resumed snapshot preserves entered and blank cells');
SELECT (:'snapshot'::jsonb#>>'{rounds,0,players,0,cells,4,version}')::bigint AS scored_version,
       (:'snapshot'::jsonb#>>'{rounds,0,players,0,cells,5,version}')::bigint AS blank_version \gset
SELECT pg_temp.resume_assert(:'scored_version'::bigint>1 AND :'blank_version'::bigint>0,'both cells have a new generation');
SELECT pg_temp.resume_assert(public.write_score(:'ordinary',NULL,:'player',5,'set',7,1,gen_random_uuid(),'old-played')->>'status'='conflict'
 AND public.write_score(:'ordinary',NULL,:'player',6,'set',4,0,gen_random_uuid(),'old-blank')->>'status'='conflict','old queued writes cannot win');
SELECT pg_temp.resume_assert(public.write_score(:'ordinary',NULL,:'player',6,'set',4,:'blank_version',gen_random_uuid(),'fresh')->>'status'='accepted','fresh score accepted');
SELECT pg_temp.resume_assert(public.get_shared_round(:'mirror_link')#>>'{players,0,scores,5}'='4'
 AND public.get_shared_round(:'mirror_link')->'completed'='false','separate existing watch link follows resumed ledger');
SELECT pg_temp.denied_resume(format('SELECT public.end_casual_round(%L,1)',:'ordinary'),'40001','REVISION_CONFLICT');
SELECT public.end_resumable_casual_round(:'ordinary',(public.sync_capabilities(:'ordinary')->>'revision')::bigint) AS second_close \gset
SELECT pg_temp.denied_resume(format('SELECT public.resume_casual_round(%L,%L,%s)',:'ordinary',:'closed_at',:'closed_revision'),'40001','EARLY_END_CONFLICT');
SELECT pg_temp.denied_resume(format('SELECT public.end_casual_round(%L,1)',:'ordinary'),'40001','REVISION_CONFLICT');
SELECT public.resume_casual_round(:'ordinary',(:'second_close'::jsonb->>'ended_at')::timestamptz,(:'second_close'::jsonb->>'revision')::bigint);
SELECT pg_temp.denied_resume(format('SELECT public.resume_casual_round(%L,%L,%s)',:'ordinary',:'closed_at',:'closed_revision'),'40001','EARLY_END_CONFLICT');
SELECT public.resume_published_round('undo-watch',:'watch_at') AS watch_open \gset
SELECT pg_temp.resume_assert(public.resume_published_round('undo-watch',:'watch_at')=:'watch_open'::jsonb
 AND :'watch_open'::jsonb#>'{snapshot,players,0,scores}'='[0,3,0]' AND :'watch_open'::jsonb#>'{snapshot,completed}'='false'
 AND NOT ((:'watch_open'::jsonb->'snapshot') ?| ARRAY['endedAt','endedEarly','completionReason','settlementPending']),'watch receipt retry preserves scores, removes terminal markers');
SELECT pg_temp.denied_resume(format('SELECT public.publish_shared_round(%L,%L)','undo-watch',:'card'),'40001','STALE_ROUND_GENERATION');
SELECT pg_temp.denied_resume(format('SELECT public.end_published_round(%L,%L)','undo-watch',:'card'),'40001','STALE_ROUND_GENERATION');
SELECT jsonb_set(:'card'::jsonb||jsonb_build_object('resumedAt',:'watch_open'::jsonb->>'resumed_at'),'{players,0,scores}','[0,3,6]') AS fresh_watch \gset
SELECT public.publish_shared_round('undo-watch',:'fresh_watch');
SELECT pg_temp.resume_assert(public.get_shared_round(:'watch_link')#>'{players,0,scores}'='[0,3,6]','watch link continues scoring');
SELECT public.end_resumable_published_round('undo-watch',:'fresh_watch') AS second_watch \gset
SELECT pg_temp.denied_resume(format('SELECT public.resume_published_round(%L,%L)','undo-watch',:'watch_at'),'40001','EARLY_END_CONFLICT');
SELECT public.resume_published_round('undo-watch',(:'second_watch'::jsonb->>'ended_at')::timestamptz) AS second_watch_open \gset
SELECT pg_temp.denied_resume(format('SELECT public.publish_shared_round(%L,%L)','undo-watch',:'fresh_watch'),'40001','STALE_ROUND_GENERATION');
SELECT public.publish_shared_round('undo-watch',:'card'::jsonb||jsonb_build_object('completed',true,'resumedAt',:'second_watch_open'::jsonb->>'resumed_at'));
SELECT pg_temp.denied_resume(format('SELECT public.resume_published_round(%L,%L)','undo-watch',:'second_watch'::jsonb->>'ended_at'),'40001','EARLY_END_CONFLICT');
SELECT public.end_resumable_casual_round(:'empty_card',0) AS closed_empty \gset
SELECT public.resume_casual_round(:'empty_card',(:'closed_empty'::jsonb->>'ended_at')::timestamptz,(:'closed_empty'::jsonb->>'revision')::bigint);
RESET ROLE;
SELECT pg_temp.resume_assert((SELECT count(*)=2 FROM public.score_events WHERE contest_id=:'ordinary')
 AND (SELECT count(*)=0 FROM public.score_events WHERE contest_id=:'empty_card'),'resuming adds no scores or tombstones');
ROLLBACK;
SELECT 'PASS: resume early ending' AS result;

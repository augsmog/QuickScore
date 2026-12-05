-- Run after the early-end proposal on a disposable database with the sync API.
BEGIN;
CREATE FUNCTION pg_temp.check_ok(ok boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'early end: %',label; END IF; END $$;
CREATE FUNCTION pg_temp.expect_error(statement text, code text, message text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE statement;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE=code AND SQLERRM=message THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'Expected % for %',message,statement;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.check_ok(boolean,text),pg_temp.expect_error(text,text,text) TO authenticated,anon;
SELECT gen_random_uuid() AS host,gen_random_uuid() AS member,gen_random_uuid() AS outsider,gen_random_uuid() AS purger,gen_random_uuid() AS successor,
       gen_random_uuid() AS ordinary,gen_random_uuid() AS empty_card,gen_random_uuid() AS tournament,
       gen_random_uuid() AS unknown_kind,gen_random_uuid() AS multiple,gen_random_uuid() AS grouped,gen_random_uuid() AS watch_id,gen_random_uuid() AS player,gen_random_uuid() AS op \gset
INSERT INTO auth.users(id) VALUES (:'host'),(:'member'),(:'outsider'),(:'purger'),(:'successor');
INSERT INTO public.contests(id,owner_id,name,course,protocol,sync_enabled,invite_code,event_kind,is_tournament) VALUES
 (:'ordinary',:'host','Ordinary','{}',1,true,'ENDTAA','ordinary',false),(:'empty_card',:'host','Empty','{}',1,true,'ENDTAB','ordinary',false),
 (:'tournament',:'host','Tournament','{}',1,true,'ENDTAC','tournament',true),(:'unknown_kind',:'host','Legacy','{}',1,true,'ENDTAD',NULL,false),
 (:'multiple',:'host','Multiple','{}',1,true,'ENDTAE','ordinary',false),
 (:'grouped',:'host','Grouped','{}',1,true,'ENDTAF','ordinary',false);
INSERT INTO public.contest_rounds(contest_id,round_number,name) VALUES(:'multiple',2,'Second');
INSERT INTO public.contest_groups(contest_id,round_id,name)
 SELECT :'grouped',r.id,g FROM public.contest_rounds r CROSS JOIN (VALUES('Group A'),('Group B')) t(g) WHERE r.contest_id=:'grouped';
SET CONSTRAINTS remember_tournament_group,remember_tournament_round IMMEDIATE;
DELETE FROM public.contest_groups WHERE contest_id=:'grouped' AND name='Group B';
DELETE FROM public.contest_rounds WHERE contest_id=:'multiple' AND round_number=2;
SELECT pg_temp.check_ok((SELECT bool_and(event_kind='tournament') FROM public.contests WHERE id IN (:'grouped',:'multiple')),'tournament identity survives group/round removal');
INSERT INTO public.contest_players(id,contest_id,name) VALUES(:'player',:'ordinary','Pat');
INSERT INTO public.contest_memberships(contest_id,user_id,role,status) VALUES(:'ordinary',:'member','scorer','approved');
SELECT pg_temp.check_ok(NOT has_function_privilege('anon','public.end_casual_round(uuid,bigint)','EXECUTE')
 AND NOT has_function_privilege('authenticated','public.seal_watch_round(uuid,jsonb,timestamptz)','EXECUTE'),'RPC ACLs');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'member','role','authenticated','is_anonymous',false)::text,true);
SELECT pg_temp.expect_error(format('SELECT public.end_casual_round(%L,0)',:'ordinary'),'42501','HOST_REQUIRED');
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'host','role','authenticated','is_anonymous',true)::text,true);
SELECT pg_temp.expect_error(format('SELECT public.end_casual_round(%L,0)',:'ordinary'),'42501','HOST_REQUIRED');
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'host','role','authenticated','is_anonymous',false)::text,true);
SELECT pg_temp.expect_error(format('SELECT public.end_casual_round(%L,0)',:'tournament'),'55000','ORDINARY_ROUND_REQUIRED');
SELECT pg_temp.expect_error(format('SELECT public.end_casual_round(%L,0)',:'unknown_kind'),'55000','ORDINARY_ROUND_REQUIRED');
SELECT pg_temp.expect_error(format('SELECT public.end_casual_round(%L,0)',:'multiple'),'55000','ORDINARY_ROUND_REQUIRED');
SELECT pg_temp.expect_error(format('SELECT public.end_casual_round(%L,0)',:'grouped'),'55000','ORDINARY_ROUND_REQUIRED');
SELECT pg_temp.expect_error(format('SELECT public.end_casual_round(%L,900)',:'ordinary'),'40001','REVISION_CONFLICT');
SELECT pg_temp.check_ok(public.end_casual_round(:'empty_card',0)->>'status'='ended','empty enrolled round');
SELECT pg_temp.check_ok(public.write_score(:'ordinary',NULL,:'player',6,'set',5,0,:'op','early-end-test')->>'status'='accepted','score before end');

-- Start distinct GS14 watch publications through the same entry point as released clients.
SELECT '{"eventKind":"ordinary","completed":false,"players":[{"displayName":"Pat","scores":[0,5,0],"total":5,"toPar":1}],"games":[{"game":"stroke_play","standings":[]}]}'::jsonb AS card \gset
SELECT public.publish_shared_round(:'ordinary',:'card');
SELECT public.create_share_link(:'ordinary') AS mirror_token \gset
SELECT public.publish_shared_round('watch-only',:'card');
SELECT public.create_share_link('watch-only') AS watch_token \gset
SELECT public.publish_shared_round('watch-unknown',:'card'::jsonb-'eventKind');
SELECT public.publish_shared_round('watch-tournament',jsonb_set(:'card','{eventKind}','"tournament"'));
SELECT pg_temp.expect_error(format('SELECT public.end_published_round(%L,%L)','watch-unknown',:'card'),'55000','ORDINARY_ROUND_REQUIRED');
SELECT pg_temp.expect_error(format('SELECT public.end_published_round(%L,%L)','watch-tournament',:'card'),'55000','ORDINARY_ROUND_REQUIRED');
SELECT pg_temp.expect_error(format('SELECT public.end_published_round(%L,%L)','not-published',:'card'),'42501','HOST_REQUIRED');
SELECT pg_temp.expect_error(format('SELECT public.end_published_round(%L,%L)',:'ordinary',:'card'),'55000','ENROLLED_ROUND_REQUIRED');
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'outsider','role','authenticated','is_anonymous',false)::text,true);
SELECT pg_temp.expect_error(format('SELECT public.end_published_round(%L,%L)','watch-only',:'card'),'42501','HOST_REQUIRED');
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'host','role','authenticated','is_anonymous',false)::text,true);
SELECT pg_temp.expect_error(format('SELECT public.end_published_round(%L,%L)','watch-only',jsonb_set(:'card','{players,0,scores}','[0,null,5]')),'22023','INVALID_FINAL_SNAPSHOT');
SELECT public.publish_shared_round(:'watch_id',:'card');
SELECT public.end_published_round(:'watch_id',:'card');
SELECT public.end_published_round('watch-only',:'card') AS ended_watch \gset
SELECT pg_temp.check_ok(:'ended_watch'::jsonb#>'{snapshot,players,0,scores}'='[0,5,0]' AND :'ended_watch'::jsonb#>'{snapshot,settlementPending}'='true','watch receipt carries immutable true scores and pending state');
SELECT pg_temp.check_ok(public.end_published_round('watch-only','{}')=:'ended_watch'::jsonb,'retry lost watch response');
SELECT pg_temp.check_ok(public.get_shared_round(:'watch_token')#>'{players,0,scores}'='[0,5,0]' AND public.get_shared_round(:'watch_token')->'games'='[]' AND public.get_shared_round(:'watch_token')->'endedEarly'='true' AND public.get_shared_round(:'watch_token')->'settlementPending'='true','watch blanks/payout preservation');
SELECT pg_temp.expect_error(format('SELECT public.publish_shared_round(%L,%L)','watch-only',:'card'),'55000','ROUND_ENDED');

SELECT to_regprocedure('public.spectator_board(text)') IS NOT NULL AS has_public_board \gset
\if :has_public_board
SELECT public.create_spectator_link(:'ordinary') AS board_token \gset
SELECT pg_temp.check_ok(NOT (public.spectator_board(:'board_token') ? 'ended_early_at'),'active anonymous contract remains unchanged');
\endif
SELECT public.end_casual_round(:'ordinary',(public.sync_capabilities(:'ordinary')->>'revision')::bigint) AS acknowledgment \gset
SELECT pg_temp.check_ok(public.end_casual_round(:'ordinary',0)=:'acknowledgment'::jsonb,'one end across a retry with old revision');
SELECT pg_temp.check_ok(public.get_shared_round(:'mirror_token')->'completed'='true'
 AND public.get_shared_round(:'mirror_token')#>>'{players,0,scores,5}'='5'
 AND public.get_shared_round(:'mirror_token')#>>'{players,0,scores,1}'='0','mirror comes from accepted scores, not stale published payload');
SELECT pg_temp.expect_error(format('SELECT public.publish_shared_round(%L,%L)',:'ordinary',:'card'),'55000','ROUND_ENDED');
SELECT pg_temp.expect_error(format('SELECT public.write_score(%L,NULL,%L,6,%L,6,1,%L,%L)',:'ordinary',:'player','set',gen_random_uuid(),'late'),'55000','SYNC_PAUSED');
SELECT to_regprocedure('public.reopen_card(uuid)') IS NOT NULL AS has_web_rules \gset
\if :has_web_rules
SELECT pg_temp.expect_error(format('SELECT public.reopen_card(%L)',:'ordinary'),'55000','REOPEN_CLOSED');
SELECT pg_temp.check_ok(public.finalize_window(:'ordinary')->'finalized_at'='null','no correction window for an early end');
\endif
SELECT pg_temp.expect_error(format('SELECT public.finalize_tournament(%L,0)',:'ordinary'),'55000','SYNC_PAUSED');

SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'member','role','authenticated','is_anonymous',false)::text,true);
SELECT public.fetch_snapshot(:'ordinary') AS ended_snapshot \gset
SELECT pg_temp.check_ok(:'ended_snapshot'::jsonb->'completed'='true'
 AND :'ended_snapshot'::jsonb#>>'{capabilities,event_kind}'='ordinary'
 AND :'ended_snapshot'::jsonb#>>'{capabilities,ended_early_at}' IS NOT NULL
 AND :'ended_snapshot'::jsonb#>>'{rounds,0,players,0,cells,5,strokes}'='5'
 AND :'ended_snapshot'::jsonb#>'{rounds,0,players,0,cells,0,strokes}'='null','member reads exact terminal ledger');
\if :has_public_board
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims','{}',true);
SELECT public.spectator_board(:'board_token') AS public_board \gset
SELECT pg_temp.check_ok(:'public_board'::jsonb->>'ended_early_at'=:'acknowledgment'::jsonb->>'ended_at'
  AND NOT (:'public_board'::jsonb ?| ARRAY['capabilities','invite_code','owner_id','token'])
  AND :'public_board'::jsonb#>'{rounds,0,players,0,cells,5,strokes}'='5','anonymous spectator sees terminal time and true cells only');
\endif
RESET ROLE;
INSERT INTO public.contests(id,owner_id,name,course,invite_code,event_kind) VALUES(:'watch_id',:'host','Recovered','{}','ENDTAG','ordinary');
SELECT pg_temp.expect_error(format('UPDATE public.contests SET protocol=1,sync_enabled=true WHERE id=%L',:'watch_id'),'55000','ROUND_ENDED');
SELECT pg_temp.expect_error(format('UPDATE public.contests SET event_kind=%L WHERE id=%L','ordinary',:'unknown_kind'),'55000','EVENT_KIND_ALREADY_SET');
SELECT pg_temp.check_ok((SELECT count(*)=1 FROM public.score_events e WHERE e.contest_id=:'ordinary'),'no fabricated scores on end');
SELECT pg_temp.expect_error(format('UPDATE public.contests SET status=%L WHERE id=%L','active',:'ordinary'),'55000','ROUND_ENDED');
SELECT pg_temp.expect_error(format('UPDATE public.contest_players SET scores=ARRAY[7] WHERE id=%L',:'player'),'55000','ROUND_ENDED');
SELECT pg_temp.expect_error(format('UPDATE public.published_rounds SET snapshot=%L WHERE local_id=%L','{}','watch-only'),'55000','ROUND_ENDED');
-- An ended scorecard must still honor the existing account erasure workflow.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'purger','role','authenticated','is_anonymous',false)::text,true);
SELECT public.publish_shared_round('erase-watch',:'card');
SELECT public.create_share_link('erase-watch') AS erase_token \gset
RESET ROLE;
INSERT INTO public.contest_players(contest_id,user_id,name)
 SELECT w.contest_id,v.uid,v.name FROM public.published_rounds w CROSS JOIN
 (VALUES (:'purger'::uuid,'Pat'),(:'successor'::uuid,'Lin')) v(uid,name) WHERE w.owner_id=:'purger' AND w.local_id='erase-watch';
SET LOCAL ROLE authenticated;
SELECT public.end_published_round('erase-watch',:'card');
RESET ROLE;
SELECT public.purge_account(:'purger');
SELECT pg_temp.check_ok((SELECT owner_id=:'successor' AND snapshot#>>'{players,0,displayName}'='Deleted player'
 AND snapshot#>'{players,0,scores}'='[0,5,0]' AND snapshot->'endedEarly'='true' FROM public.published_rounds WHERE local_id='erase-watch'),
 'account erasure can anonymize names and transfer ownership without changing the frozen card');
ROLLBACK;
SELECT 'PASS: early ending' AS result;

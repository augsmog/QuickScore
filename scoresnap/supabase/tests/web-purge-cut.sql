-- Disposable database only. One transaction, rolled back. Needs both proposed web files.
-- AUG-1601, review of af80829 (mac-runner-2 01e99be3) and the lead's decision (64ebee20):
-- the purge_account change is cut out of the links file.
BEGIN;
CREATE FUNCTION pg_temp.assert(ok boolean,label text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'CUT_ASSERT: %',label; END IF; END $$;
CREATE FUNCTION pg_temp.denied(sql text, state text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 BEGIN EXECUTE sql; EXCEPTION WHEN OTHERS THEN
 IF SQLSTATE=state THEN RETURN; END IF; RAISE; END;
 RAISE EXCEPTION 'CUT_ASSERT: expected % for %',state,sql;
END $$;
CREATE TEMP TABLE t(k text PRIMARY KEY, v text);
GRANT ALL ON t TO authenticated, anon;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated,anon;

-- users: 1 organizer, 2 link guest (a real account), 3 ordinary app member, 4 watcher
INSERT INTO auth.users(id) SELECT ('91000000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid FROM generate_series(1,4)i;
INSERT INTO public.contests(id,owner_id,name,course,protocol,sync_enabled,invite_code,bet_unit)
VALUES('92000000-0000-0000-0000-000000000001','91000000-0000-0000-0000-000000000001','Cut round','{"name":"Course","holes":[{"num":1,"par":4,"hcp":1,"yards":400}]}',1,true,'CUT001',5);
UPDATE public.contest_rounds SET id='95000000-0000-0000-0000-000000000001' WHERE contest_id='92000000-0000-0000-0000-000000000001' AND round_number=1;
INSERT INTO public.contest_groups(id,contest_id,round_id,name,sort_order) VALUES('96000000-0000-0000-0000-000000000001','92000000-0000-0000-0000-000000000001','95000000-0000-0000-0000-000000000001','Group A',1);
INSERT INTO public.contest_players(id,contest_id,name,sort_order) SELECT ('93000000-0000-0000-0000-00000000000'||i)::uuid,'92000000-0000-0000-0000-000000000001',(ARRAY['Matt','Augie'])[i],i FROM generate_series(1,2)i;
INSERT INTO public.round_player_assignments(contest_id,round_id,player_id,group_id)
 SELECT '92000000-0000-0000-0000-000000000001','95000000-0000-0000-0000-000000000001',('93000000-0000-0000-0000-00000000000'||i)::uuid,'96000000-0000-0000-0000-000000000001' FROM generate_series(1,2)i;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"91000000-0000-0000-0000-000000000001","is_anonymous":false,"role":"authenticated"}';
INSERT INTO t SELECT 'token1', public.create_player_link('92000000-0000-0000-0000-000000000001');
SET LOCAL request.jwt.claims='{"sub":"91000000-0000-0000-0000-000000000002","is_anonymous":false,"role":"authenticated"}';
SELECT public.join_player_link(v,'93000000-0000-0000-0000-000000000001') FROM t WHERE k='token1';
RESET ROLE;

-- FINDING 2 (af80829, blocking). Someone whose link was ended, later approved as a PLAYER in the
-- app, who then opens a new link, must be refused (ALREADY_APPROVED), not turned into a scorer
-- with the picked group's scoring scopes. Ending links removes the came-in-by-link record, so
-- the old record cannot stand in for the person's current role.
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"91000000-0000-0000-0000-000000000001","is_anonymous":false,"role":"authenticated"}';
SELECT pg_temp.assert(public.revoke_player_links('92000000-0000-0000-0000-000000000001')->>'status'='revoked','the organizer ends the player links');
RESET ROLE;
SELECT pg_temp.assert(NOT EXISTS(SELECT 1 FROM public.player_link_members WHERE contest_id='92000000-0000-0000-0000-000000000001'),'ending links removes the came-in-by-link record');
-- The person asks in the app and the organizer approves them as the player Augie
-- (what approval does: the membership becomes an approved player with that player bound).
UPDATE public.contest_memberships SET role='player',player_id='93000000-0000-0000-0000-000000000002',status='approved'
 WHERE contest_id='92000000-0000-0000-0000-000000000001' AND user_id='91000000-0000-0000-0000-000000000002';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"91000000-0000-0000-0000-000000000001","is_anonymous":false,"role":"authenticated"}';
INSERT INTO t SELECT 'token2', public.create_player_link('92000000-0000-0000-0000-000000000001');
SET LOCAL request.jwt.claims='{"sub":"91000000-0000-0000-0000-000000000002","is_anonymous":false,"role":"authenticated"}';
SELECT pg_temp.denied((SELECT format($q$SELECT public.join_player_link(%L,'93000000-0000-0000-0000-000000000001')$q$,v) FROM t WHERE k='token2'),'23505');
RESET ROLE;
SELECT pg_temp.assert((SELECT role||'/'||status FROM public.contest_memberships WHERE contest_id='92000000-0000-0000-0000-000000000001' AND user_id='91000000-0000-0000-0000-000000000002')='player/approved','the approved player is still a player');
SELECT pg_temp.assert(NOT EXISTS(SELECT 1 FROM public.round_scorer_scopes WHERE contest_id='92000000-0000-0000-0000-000000000001' AND user_id='91000000-0000-0000-0000-000000000002' AND status='approved'),'and was given no scoring scope for the picked group');

-- AUG-1831 (20261128020000_web_purge_succession.sql). When the organizer deletes their account, an
-- account that is in the round only by player link or by watch code never inherits it, current or
-- ended; if nobody else is left the round goes with its organizer. Everyone else inherits as today.
-- Round 2: only a current link entrant. Round 3: only an entrant whose links ended (membership revoked,
-- record deleted). Round 4: only a watcher. Round 5: a link entrant, a watcher and an ordinary member.
-- Round 6: a member the host removed, and an ordinary member.
INSERT INTO auth.users(id) SELECT ('91000000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid FROM generate_series(5,11)i;
INSERT INTO public.contests(id,owner_id,name,course,protocol,sync_enabled,invite_code,bet_unit)
SELECT ('92000000-0000-0000-0000-00000000000'||i)::uuid,('91000000-0000-0000-0000-'||lpad((i+3)::text,12,'0'))::uuid,'Round '||i,'{"name":"Course","holes":[{"num":1,"par":4,"hcp":1,"yards":400}]}',1,true,'CUT00'||i,5 FROM generate_series(2,6)i;
INSERT INTO public.contest_players(id,contest_id,name,sort_order) SELECT ('94000000-0000-0000-0000-00000000000'||i)::uuid,('92000000-0000-0000-0000-00000000000'||i)::uuid,'Matt',1 FROM generate_series(2,6)i;
-- round 2: current link entrant (user 2), with the record
INSERT INTO public.contest_memberships(contest_id,user_id,role,player_id,status) VALUES('92000000-0000-0000-0000-000000000002','91000000-0000-0000-0000-000000000002','scorer',NULL,'approved');
INSERT INTO public.player_links(token_hash,contest_id,kind) VALUES('cut-link-2','92000000-0000-0000-0000-000000000002','player');
INSERT INTO public.player_link_members(contest_id,user_id,token_hash,player_id) VALUES('92000000-0000-0000-0000-000000000002','91000000-0000-0000-0000-000000000002','cut-link-2','94000000-0000-0000-0000-000000000002');
-- round 3: ended entrant: the links-ending step leaves a revoked membership and no record
INSERT INTO public.contest_memberships(contest_id,user_id,role,player_id,status) VALUES('92000000-0000-0000-0000-000000000003','91000000-0000-0000-0000-000000000002','scorer',NULL,'revoked');
-- round 4: watcher by code
INSERT INTO public.contest_memberships(contest_id,user_id,role,player_id,status) VALUES('92000000-0000-0000-0000-000000000004','91000000-0000-0000-0000-000000000004','viewer',NULL,'approved');
INSERT INTO public.watch_code_members(contest_id,user_id) VALUES('92000000-0000-0000-0000-000000000004','91000000-0000-0000-0000-000000000004');
-- round 5: link entrant (2), watcher (4) and an appointed scorer (3, the highest id so they would come last)
INSERT INTO public.contest_memberships(contest_id,user_id,role,player_id,status) VALUES
 ('92000000-0000-0000-0000-000000000005','91000000-0000-0000-0000-000000000002','scorer',NULL,'approved'),
 ('92000000-0000-0000-0000-000000000005','91000000-0000-0000-0000-000000000004','viewer',NULL,'approved'),
 ('92000000-0000-0000-0000-000000000005','91000000-0000-0000-0000-000000000003','scorer',NULL,'approved');
INSERT INTO public.player_links(token_hash,contest_id,kind) VALUES('cut-link-5','92000000-0000-0000-0000-000000000005','player');
INSERT INTO public.player_link_members(contest_id,user_id,token_hash,player_id) VALUES('92000000-0000-0000-0000-000000000005','91000000-0000-0000-0000-000000000002','cut-link-5','94000000-0000-0000-0000-000000000005');
INSERT INTO public.watch_code_members(contest_id,user_id) VALUES('92000000-0000-0000-0000-000000000005','91000000-0000-0000-0000-000000000004');
-- round 6: a scorer the host removed (user 2, lowest id) and an appointed scorer (3)
INSERT INTO public.contest_memberships(contest_id,user_id,role,player_id,status) VALUES
 ('92000000-0000-0000-0000-000000000006','91000000-0000-0000-0000-000000000002','scorer',NULL,'revoked'),
 ('92000000-0000-0000-0000-000000000006','91000000-0000-0000-0000-000000000003','scorer',NULL,'approved');
SELECT public.purge_account('91000000-0000-0000-0000-000000000005');
SELECT public.purge_account('91000000-0000-0000-0000-000000000006');
SELECT public.purge_account('91000000-0000-0000-0000-000000000007');
SELECT public.purge_account('91000000-0000-0000-0000-000000000008');
SELECT public.purge_account('91000000-0000-0000-0000-000000000009');
SELECT pg_temp.assert(NOT EXISTS(SELECT 1 FROM public.contests WHERE id='92000000-0000-0000-0000-000000000002'),'a current link entrant never inherits: the round goes with its organizer');
SELECT pg_temp.assert(NOT EXISTS(SELECT 1 FROM public.contests WHERE id='92000000-0000-0000-0000-000000000003'),'an entrant whose links ended never inherits: the round goes with its organizer');
SELECT pg_temp.assert(NOT EXISTS(SELECT 1 FROM public.contests WHERE id='92000000-0000-0000-0000-000000000004'),'a watcher by code never inherits: the round goes with its organizer');
SELECT pg_temp.assert((SELECT owner_id FROM public.contests WHERE id='92000000-0000-0000-0000-000000000005')='91000000-0000-0000-0000-000000000003','with an ordinary member present, the round passes to them, not to the link entrant or watcher');
SELECT pg_temp.assert((SELECT owner_id FROM public.contests WHERE id='92000000-0000-0000-0000-000000000006')='91000000-0000-0000-0000-000000000003','a member the host removed does not inherit');
SELECT 'PASS: web purge cut' AS result;
ROLLBACK;

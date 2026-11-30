-- Disposable database only. One transaction, rolled back. Needs the links file and the score rules file.
-- AUG-1601 / AUG-1831: who inherits a round when the organizer deletes their account, and what a
-- link or a code does to a membership. Every state below is made by the real functions (the link,
-- the watch code, ending links, Remove, the app's approval upsert as production writes it),
-- not typed in. Written first: findings 1 to 3 of review 476a5d14 fail on 5d8ff0c.
BEGIN;
CREATE FUNCTION pg_temp.assert(ok boolean,label text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'CUT_ASSERT: %',label; END IF; END $$;
CREATE FUNCTION pg_temp.denied(sql text, state text, msg text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE m text;
BEGIN
 BEGIN EXECUTE sql; EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS m = MESSAGE_TEXT;
  IF SQLSTATE=state AND m=msg THEN RETURN; END IF;
  RAISE EXCEPTION 'CUT_ASSERT: expected % % for %, got % %',state,msg,sql,SQLSTATE,m; END;
 RAISE EXCEPTION 'CUT_ASSERT: expected % % for %',state,msg,sql;
END $$;
CREATE TEMP TABLE t(k text PRIMARY KEY, v text);
GRANT ALL ON t TO authenticated, anon;
CREATE FUNCTION pg_temp.u(i int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('91000000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid $$;
CREATE FUNCTION pg_temp.c(k int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('92000000-0000-0000-0000-'||lpad(k::text,12,'0'))::uuid $$;
CREATE FUNCTION pg_temp.p(k int, n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('94000000-0000-0000-'||lpad(n::text,4,'0')||'-'||lpad(k::text,12,'0'))::uuid $$;
CREATE FUNCTION pg_temp.as_user(i int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM set_config('request.jwt.claims',format('{"sub":"%s","is_anonymous":false,"role":"authenticated"}',pg_temp.u(i)),true); END $$;
-- Contest k, owner = owner_i, two players (n=1,2) in one group.
CREATE FUNCTION pg_temp.mk(k int, owner_i int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r uuid; g uuid := ('96000000-0000-0000-0000-'||lpad(k::text,12,'0'))::uuid;
BEGIN
 INSERT INTO public.contests(id,owner_id,name,course,protocol,sync_enabled,invite_code,bet_unit)
  VALUES(pg_temp.c(k),pg_temp.u(owner_i),'Cut '||k,'{"name":"Course","holes":[{"num":1,"par":4,"hcp":1,"yards":400}]}',1,true,'CUT'||lpad(k::text,3,'0'),5);
 SELECT id INTO r FROM public.contest_rounds WHERE contest_id=pg_temp.c(k) AND round_number=1;
 INSERT INTO public.contest_groups(id,contest_id,round_id,name,sort_order) VALUES(g,pg_temp.c(k),r,'Group A',1);
 INSERT INTO public.contest_players(id,contest_id,name,sort_order) VALUES(pg_temp.p(k,1),pg_temp.c(k),'Matt',1),(pg_temp.p(k,2),pg_temp.c(k),'Augie',2);
 INSERT INTO public.round_player_assignments(contest_id,round_id,player_id,group_id) VALUES(pg_temp.c(k),r,pg_temp.p(k,1),g),(pg_temp.c(k),r,pg_temp.p(k,2),g);
END $$;
-- users: 1 organizer of contest 1; 2 link guest; 3 appointed scorer; 4 watcher; 5..10 organizers of contests 2..7
INSERT INTO auth.users(id) SELECT pg_temp.u(i) FROM generate_series(1,10)i;
SELECT pg_temp.mk(1,1);
SELECT pg_temp.mk(k,k+3) FROM generate_series(2,7)k;
-- The production app-approval write, exactly as decide_join_request does it.
CREATE FUNCTION pg_temp.app_approve(k int, i int, pl int) RETURNS void LANGUAGE sql AS $$
 INSERT INTO public.contest_memberships(contest_id,user_id,role,player_id,status) VALUES(pg_temp.c(k),pg_temp.u(i),'player',pg_temp.p(k,pl),'approved')
  ON CONFLICT (contest_id,user_id) DO UPDATE SET role='player',player_id=excluded.player_id,status='approved',updated_at=now() $$;
CREATE FUNCTION pg_temp.src(k int, i int) RETURNS text LANGUAGE sql AS $$ SELECT coalesce(grant_source,'app') FROM public.contest_memberships WHERE contest_id=pg_temp.c(k) AND user_id=pg_temp.u(i) $$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated,anon;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(1);
INSERT INTO t SELECT 'tok1', public.create_player_link(pg_temp.c(1));
SELECT pg_temp.as_user(2);
SELECT public.join_player_link(v,pg_temp.p(1,1)) FROM t WHERE k='tok1';
RESET ROLE;
SELECT pg_temp.assert(pg_temp.src(1,2)='link','a membership a link made records that source');

-- FINDING 2 (reviews af80829 and 5d8ff0c): the organizer REMOVES the link entrant one by one (not "end all links"),
-- the person is approved as a player in the app, then opens a valid link. The current role decides: refused, still a player.
SET LOCAL ROLE authenticated; SELECT pg_temp.as_user(1);
SELECT public.revoke_membership(pg_temp.c(1),pg_temp.u(2));
RESET ROLE;
SELECT pg_temp.assert(pg_temp.src(1,2)='link' AND (SELECT status FROM public.contest_memberships WHERE contest_id=pg_temp.c(1) AND user_id=pg_temp.u(2))='revoked','removing keeps the source on a revoked row');
SELECT pg_temp.app_approve(1,2,2);
SELECT pg_temp.assert(pg_temp.src(1,2)='app','an app approval overwrites the source');
SET LOCAL ROLE authenticated; SELECT pg_temp.as_user(1);
INSERT INTO t SELECT 'tok1b', public.create_player_link(pg_temp.c(1));
SELECT pg_temp.as_user(2);
SELECT pg_temp.denied((SELECT format($q$SELECT public.join_player_link(%L,%L)$q$,v,pg_temp.p(1,1)) FROM t WHERE k='tok1b'),'23505','ALREADY_APPROVED');
RESET ROLE;
SELECT pg_temp.assert((SELECT role||'/'||status FROM public.contest_memberships WHERE contest_id=pg_temp.c(1) AND user_id=pg_temp.u(2))='player/approved','the approved player is still a player');
SELECT pg_temp.assert(NOT EXISTS(SELECT 1 FROM public.round_scorer_scopes WHERE contest_id=pg_temp.c(1) AND user_id=pg_temp.u(2) AND status='approved'),'and was given no scoring scope');

-- FINDING 3 (review 5d8ff0c): a watcher who is later approved as a player is a legitimate successor.
-- Contest 2: watcher 4 by code, then approved as a player; organizer 5 deletes their account: the round passes to 4, with its scores.
SET LOCAL ROLE authenticated; SELECT pg_temp.as_user(4);
SELECT pg_temp.assert(public.watch_code('CUT002')->>'status'='watching','a visitor watches by code');
RESET ROLE;
SELECT pg_temp.assert(pg_temp.src(2,4)='code','a membership a code made records that source');
SELECT pg_temp.app_approve(2,4,1);
SELECT pg_temp.assert(pg_temp.src(2,4)='app','approval of a watcher overwrites the source');
INSERT INTO public.score_events(id,contest_id,round_id,player_id,hole,strokes,entered_by,actor,cell_version)
 SELECT gen_random_uuid(),pg_temp.c(2),r.id,pg_temp.p(2,1),1,4,pg_temp.u(5),pg_temp.u(5),1 FROM public.contest_rounds r WHERE r.contest_id=pg_temp.c(2) AND r.round_number=1;
SELECT public.purge_account(pg_temp.u(5));
SELECT pg_temp.assert((SELECT owner_id FROM public.contests WHERE id=pg_temp.c(2))=pg_temp.u(4),'a watcher later approved as a player inherits the round');
SELECT pg_temp.assert((SELECT count(*) FROM public.score_events WHERE contest_id=pg_temp.c(2))>0,'and its scores survive');

-- The owner's recorded choice. Contest 3: only a current link entrant. 4: only an entrant whose links were ended
-- (the real "end all links"). 5: only a watcher. In each the round goes with its organizer.
SET LOCAL ROLE authenticated; SELECT pg_temp.as_user(6);
INSERT INTO t SELECT 'tok3', public.create_player_link(pg_temp.c(3));
SELECT pg_temp.as_user(2);
SELECT public.join_player_link(v,pg_temp.p(3,1)) FROM t WHERE k='tok3';
SELECT pg_temp.as_user(7);
INSERT INTO t SELECT 'tok4', public.create_player_link(pg_temp.c(4));
SELECT pg_temp.as_user(2);
SELECT public.join_player_link(v,pg_temp.p(4,1)) FROM t WHERE k='tok4';
SELECT pg_temp.as_user(7);
SELECT pg_temp.assert(public.revoke_player_links(pg_temp.c(4))->>'status'='revoked','the organizer ends the links of contest 4');
SELECT pg_temp.as_user(4);
SELECT pg_temp.assert(public.watch_code('CUT005')->>'status'='watching','a watcher joins contest 5');
RESET ROLE;
SELECT public.purge_account(pg_temp.u(6)); SELECT public.purge_account(pg_temp.u(7)); SELECT public.purge_account(pg_temp.u(8));
SELECT pg_temp.assert(NOT EXISTS(SELECT 1 FROM public.contests WHERE id=pg_temp.c(3)),'a current link entrant never inherits: the round goes with its organizer');
SELECT pg_temp.assert(NOT EXISTS(SELECT 1 FROM public.contests WHERE id=pg_temp.c(4)),'an entrant whose links ended never inherits: the round goes with its organizer');
SELECT pg_temp.assert(NOT EXISTS(SELECT 1 FROM public.contests WHERE id=pg_temp.c(5)),'a watcher by code never inherits: the round goes with its organizer');

-- Contest 6: a link entrant, a watcher and an appointed scorer (3): the appointed scorer inherits.
-- Contest 7: a member the host removed (2, lowest id) and an appointed scorer (3): the appointed scorer inherits.
SET LOCAL ROLE authenticated; SELECT pg_temp.as_user(9);
INSERT INTO t SELECT 'tok6', public.create_player_link(pg_temp.c(6));
SELECT pg_temp.as_user(2);
SELECT public.join_player_link(v,pg_temp.p(6,1)) FROM t WHERE k='tok6';
SELECT pg_temp.as_user(4);
SELECT public.watch_code('CUT006');
RESET ROLE;
INSERT INTO public.contest_memberships(contest_id,user_id,role,player_id,status) VALUES(pg_temp.c(6),pg_temp.u(3),'scorer',NULL,'approved'),(pg_temp.c(7),pg_temp.u(3),'scorer',NULL,'approved'),(pg_temp.c(7),pg_temp.u(2),'scorer',NULL,'approved');
SELECT pg_temp.assert(pg_temp.src(6,3)='app','an appointed scorer has no link or code source');
SET LOCAL ROLE authenticated; SELECT pg_temp.as_user(10);
SELECT public.revoke_membership(pg_temp.c(7),pg_temp.u(2));
RESET ROLE;
SELECT public.purge_account(pg_temp.u(9)); SELECT public.purge_account(pg_temp.u(10));
SELECT pg_temp.assert((SELECT owner_id FROM public.contests WHERE id=pg_temp.c(6))=pg_temp.u(3),'with an appointed scorer present, the round passes to them, not to the link entrant or watcher');
SELECT pg_temp.assert((SELECT owner_id FROM public.contests WHERE id=pg_temp.c(7))=pg_temp.u(3),'a member the host removed does not inherit');

-- The source cannot be set by a client: the trigger function is closed, and the column only changes through the functions above.
SELECT pg_temp.assert(NOT has_function_privilege('authenticated','public.set_membership_grant_source()','execute'),'the grant-source trigger function is internal');
SELECT 'PASS: web purge cut' AS result;
ROLLBACK;

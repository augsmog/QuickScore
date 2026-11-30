-- PROPOSED, NOT APPLIED. Apply AFTER 20261128000000_web_player_links.sql (it needs that file's tables)
-- and before or together with it in one owner step; never apply the links file without this one.
-- AUG-1831 (cut out of the links file, AUG-1601 lead decision 64ebee20; intent 75d6b765).
--
-- When an organizer deletes their account, public.purge_account hands their rounds to the first
-- other member by user id. Intent (the owner's recorded choice): an account that is in a round only
-- by player link or by watch code never inherits it, whether the link is current or ended. If nobody
-- else is left, the round goes with its organizer, as a round with nobody else in it already does.
--
-- One WHERE clause of the successor query gains three lines:
--   * not a member the host removed or whose links were ended (status revoked). Ending links marks
--     the people who came in by link as revoked, so this is what keeps an ENDED entrant out, without
--     keeping a came-in-by-link record after the links end.
--   * not someone on record as having come in by a player link (a current entrant);
--   * not someone on record as having come in by a watch code.
-- Everything else is exactly production's rule: owner, grants and settings are kept. It refuses to
-- run unless the function is exactly production's, and checks the result.
BEGIN;
DO $purge$
DECLARE def text; body text; o oid := 'public.purge_account(uuid)'::regprocedure;
BEGIN
 IF to_regclass('public.player_link_members') IS NULL OR to_regclass('public.watch_code_members') IS NULL THEN
  RAISE EXCEPTION 'Apply 20261128000000_web_player_links.sql first'; END IF;
 SELECT p.prosrc, pg_get_functiondef(p.oid) INTO body, def FROM pg_proc p WHERE p.oid=o;
 IF md5(body) IS DISTINCT FROM '16712b9d8713a846eb83585b4e6ad714' THEN RAISE EXCEPTION 'purge_account is not the expected version (before)'; END IF;
 IF (length(def)-length(replace(def,$a$      WHERE m.contest_id = cid AND m.user_id <> p_user_id
$a$,'')))<>length($a$      WHERE m.contest_id = cid AND m.user_id <> p_user_id
$a$) THEN
  RAISE EXCEPTION 'purge_account: the successor rule was not found exactly once'; END IF;
 EXECUTE replace(def,$a$      WHERE m.contest_id = cid AND m.user_id <> p_user_id
$a$,$c$      WHERE m.contest_id = cid AND m.user_id <> p_user_id
        AND m.status <> 'revoked'
        AND NOT EXISTS (SELECT 1 FROM public.player_link_members j WHERE j.contest_id = cid AND j.user_id = m.user_id)
        AND NOT EXISTS (SELECT 1 FROM public.watch_code_members w WHERE w.contest_id = cid AND w.user_id = m.user_id)
$c$);
 IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid=o) IS DISTINCT FROM 'd18b8f60efe4e41063bed575ffe2ffe1' THEN RAISE EXCEPTION 'purge_account did not end as the reviewed body'; END IF;
END $purge$;
NOTIFY pgrst, 'reload schema';
COMMIT;

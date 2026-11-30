-- Rollback for proposed/20261128020000_web_purge_succession.sql. Run this BEFORE the links file's
-- rollback. Puts public.purge_account's successor rule back exactly as production has it.
BEGIN;
DO $purge$
DECLARE def text; body text; o oid := 'public.purge_account(uuid)'::regprocedure;
BEGIN
 SELECT p.prosrc, pg_get_functiondef(p.oid) INTO body, def FROM pg_proc p WHERE p.oid=o;
 IF md5(body) IS DISTINCT FROM 'd18b8f60efe4e41063bed575ffe2ffe1' THEN RAISE EXCEPTION 'purge_account is not the expected version (rollback)'; END IF;
 IF (length(def)-length(replace(def,$a$      WHERE m.contest_id = cid AND m.user_id <> p_user_id
        AND m.status <> 'revoked'
        AND NOT EXISTS (SELECT 1 FROM public.player_link_members j WHERE j.contest_id = cid AND j.user_id = m.user_id)
        AND NOT EXISTS (SELECT 1 FROM public.watch_code_members w WHERE w.contest_id = cid AND w.user_id = m.user_id)
$a$,'')))<>length($a$      WHERE m.contest_id = cid AND m.user_id <> p_user_id
        AND m.status <> 'revoked'
        AND NOT EXISTS (SELECT 1 FROM public.player_link_members j WHERE j.contest_id = cid AND j.user_id = m.user_id)
        AND NOT EXISTS (SELECT 1 FROM public.watch_code_members w WHERE w.contest_id = cid AND w.user_id = m.user_id)
$a$) THEN
  RAISE EXCEPTION 'purge_account: the successor rule was not found exactly once'; END IF;
 EXECUTE replace(def,$a$      WHERE m.contest_id = cid AND m.user_id <> p_user_id
        AND m.status <> 'revoked'
        AND NOT EXISTS (SELECT 1 FROM public.player_link_members j WHERE j.contest_id = cid AND j.user_id = m.user_id)
        AND NOT EXISTS (SELECT 1 FROM public.watch_code_members w WHERE w.contest_id = cid AND w.user_id = m.user_id)
$a$,$c$      WHERE m.contest_id = cid AND m.user_id <> p_user_id
$c$);
 IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid=o) IS DISTINCT FROM '16712b9d8713a846eb83585b4e6ad714' THEN RAISE EXCEPTION 'purge_account did not end as the reviewed body'; END IF;
END $purge$;
NOTIFY pgrst, 'reload schema';
COMMIT;

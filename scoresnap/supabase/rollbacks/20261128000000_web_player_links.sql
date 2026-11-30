-- Rollback for proposed/20261128000000_web_player_links.sql.
-- Removes everyone who joined by a player link, then the link objects. Scores those
-- guests entered stay: accepted score events are never deleted by a rollback.
BEGIN;
LOCK TABLE public.contests IN ACCESS EXCLUSIVE MODE;
-- DELETES MEMBERSHIPS (needs the owner's yes, named in the apply/rollback text): every membership
-- a link or a code created and nobody has since approved or appointed (grant_source still set) is
-- DELETED, not marked revoked, so a removed entrant can never be picked as a round's successor
-- once the old succession rule is back. Their accepted scores stay. Scorer scopes they held are revoked first.
UPDATE public.round_scorer_scopes s SET status='revoked'
 WHERE EXISTS(SELECT 1 FROM public.contest_memberships m WHERE m.contest_id=s.contest_id AND m.user_id=s.user_id AND m.grant_source IS NOT NULL);
UPDATE public.contests c SET sync_revision=sync_revision+1
 WHERE EXISTS(SELECT 1 FROM public.contest_memberships m WHERE m.contest_id=c.id AND m.grant_source IS NOT NULL);
DELETE FROM public.contest_memberships m WHERE m.grant_source IS NOT NULL;
-- Refuse while the score rules file is still applied: it calls objects dropped here.
DO $$ BEGIN
 IF (SELECT p.prosrc LIKE '%score_flags%' FROM pg_proc p WHERE p.oid='public.submit_score(uuid,uuid,uuid,integer,text,integer,bigint,uuid,text,bigint)'::regprocedure) THEN
  RAISE EXCEPTION 'Roll back 20261128010000_web_score_rules.sql first';
 END IF;
END $$;
DELETE FROM public.sync_join_budgets b WHERE b.scope LIKE 'watch:%';
DROP TRIGGER web_links_finalized ON public.contests;
DROP FUNCTION public.note_contest_finalized();
DROP FUNCTION public.resolve_score_flag(uuid,boolean);
DROP FUNCTION public.list_score_flags(uuid);
DROP FUNCTION public.reopen_card(uuid);
DROP FUNCTION public.watch_code(text);
DROP FUNCTION public.assign_player_link_member(uuid,uuid,uuid);
DROP FUNCTION public.list_player_link_members(uuid);
DROP FUNCTION public.spectator_board(text);
DROP FUNCTION public.join_player_link(text,uuid);
DROP FUNCTION public.player_link_roster(text);
DROP FUNCTION public.revoke_spectator_links(uuid);
DROP FUNCTION public.revoke_player_links(uuid);
DROP FUNCTION public.create_spectator_link(uuid);
DROP FUNCTION public.create_player_link(uuid);
DROP FUNCTION public.new_round_link(uuid,text);
DROP FUNCTION public.round_link_contest(text,text);
DROP FUNCTION public.claim_group_cards(uuid,uuid);
DROP FUNCTION public.flag_host(uuid,uuid,uuid);
DROP FUNCTION public.group_card_host(uuid,uuid,uuid);
DROP TABLE public.watch_code_members;
DROP TABLE public.card_reopens;
DROP TABLE public.contest_finalizations;
DROP TABLE public.score_flags;
DROP TABLE public.group_card_hosts;
DROP TABLE public.player_link_members;
DROP TABLE public.player_links;
DROP TRIGGER contest_memberships_grant_source ON public.contest_memberships;
DROP FUNCTION public.set_membership_grant_source();
ALTER TABLE public.contest_memberships DROP COLUMN grant_source;
-- Put public.purge_account's successor rule back exactly as production has it.
DO $purge$
DECLARE def text; body text; o oid := 'public.purge_account(uuid)'::regprocedure;
BEGIN
 SELECT p.prosrc, pg_get_functiondef(p.oid) INTO body, def FROM pg_proc p WHERE p.oid=o;
 IF md5(body) IS DISTINCT FROM 'f74708e509c419e0f7aab93e40f97bc9' THEN RAISE EXCEPTION 'purge_account is not the expected version (rollback)'; END IF;
 IF (length(def)-length(replace(def,$a$      WHERE m.contest_id = cid AND m.user_id <> p_user_id
        AND m.status = 'approved'
        AND m.grant_source IS NULL
$a$,'')))<>length($a$      WHERE m.contest_id = cid AND m.user_id <> p_user_id
        AND m.status = 'approved'
        AND m.grant_source IS NULL
$a$) THEN
  RAISE EXCEPTION 'purge_account: the successor rule was not found exactly once'; END IF;
 EXECUTE replace(def,$a$      WHERE m.contest_id = cid AND m.user_id <> p_user_id
        AND m.status = 'approved'
        AND m.grant_source IS NULL
$a$,$c$      WHERE m.contest_id = cid AND m.user_id <> p_user_id
$c$);
 IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid=o) IS DISTINCT FROM '16712b9d8713a846eb83585b4e6ad714' THEN RAISE EXCEPTION 'purge_account did not end as the reviewed body'; END IF;
END $purge$;
NOTIFY pgrst, 'reload schema';
COMMIT;

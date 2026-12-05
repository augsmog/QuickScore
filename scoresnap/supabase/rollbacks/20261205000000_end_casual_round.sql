-- Reverse before the first early end. Once a card is sealed, keep its write
-- barriers/receipts and use a forward migration. To suspend new endings
-- without losing history, revoke the two end RPC grants from authenticated.
BEGIN;
LOCK TABLE public.contests IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM public.contests WHERE ended_early_at IS NOT NULL) THEN
    RAISE EXCEPTION 'EARLY_END_HISTORY_EXISTS' USING ERRCODE='55000';
  END IF;
END $$;

DROP TRIGGER guard_round_identity ON public.contests;
DROP TRIGGER guard_ended_watch_enrollment ON public.contests;
DROP TRIGGER remember_tournament_round ON public.contest_rounds;
DROP TRIGGER remember_tournament_group ON public.contest_groups;
DROP TRIGGER guard_ended_score_event ON public.score_events;
DROP TRIGGER guard_ended_score_cache ON public.contest_players;
DROP TRIGGER guard_ended_watch ON public.published_rounds;
DROP FUNCTION public.end_casual_round(uuid,bigint),public.end_published_round(text,jsonb),public.seal_watch_round(uuid,jsonb,timestamptz),
 public.guard_round_identity(),public.guard_ended_watch_enrollment(),public.remember_tournament_structure(),public.guard_ended_round_score(),public.guard_ended_watch();

-- Original sync API definitions, retaining their existing grants on replace.
CREATE OR REPLACE FUNCTION public.publish_shared_round(p_local_id text, p_snapshot jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
declare r public.published_rounds; cid uuid; clean jsonb; ended timestamptz;
begin
  perform 1 from public.contests c join public.published_rounds pr on pr.contest_id=c.id
    where pr.owner_id=auth.uid() and pr.local_id=p_local_id for update of c;
  if auth.uid() is null or coalesce((auth.jwt()->>'is_anonymous')::boolean,false) then raise exception 'owner required'; end if;
  if length(p_local_id) not between 1 and 200 or pg_column_size(p_snapshot) > 100000 then raise exception 'invalid snapshot'; end if;
  -- Serialize creation and updates for a local contest, including across devices.
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text || ':' || p_local_id,0));
  clean := public.sanitize_shared_round(p_snapshot);
  select * into r from public.published_rounds where owner_id = auth.uid() and local_id = p_local_id for update;
  if found then
    cid := r.contest_id;
    if not exists(select 1 from public.contests where id = cid and owner_id = auth.uid()) then raise exception 'owner required'; end if;
    ended := r.ended_at;
  else
    insert into public.contests(owner_id,name,course,invite_code)
      values(auth.uid(),'Shared round','{}'::jsonb,translate(upper(substr(replace(gen_random_uuid()::text,'-',''),1,6)),'01','GH')) returning id into cid;
  end if;
  if (clean->>'completed')::boolean and ended is null then ended := now(); end if;
  insert into public.published_rounds(contest_id,owner_id,local_id,snapshot,ended_at)
    values(cid,auth.uid(),p_local_id,clean,ended)
    on conflict(contest_id) do update set snapshot=excluded.snapshot, ended_at=excluded.ended_at, updated_at=now();
  -- Active links have no scheduled round end. Completion fixes their expiry once.
  if ended is not null then update public.share_links set expires_at=least(expires_at,ended + interval '7 days') where contest_id=cid; end if;
end $function$;

CREATE OR REPLACE FUNCTION public.get_shared_round(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
declare link public.share_links; snapshot jsonb;
begin
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then raise exception 'invalid link'; end if;
  -- Resolve locator without granting data, lock contest, then revalidate capability.
  perform 1 from public.contests c join public.share_links l on l.contest_id=c.id
    where l.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex') for update of c;
  select * into link from public.share_links where token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
  if not found then raise exception 'invalid link'; end if;
  if link.revoked_at is not null then raise exception 'revoked link'; end if;
  if link.expires_at <= now() then raise exception 'expired link'; end if;
  select r.snapshot into snapshot from public.published_rounds r where r.contest_id=link.contest_id;
  if exists(select 1 from public.contests c where c.id=link.contest_id and c.protocol=1)
    and exists(select 1 from public.score_events e where e.contest_id=link.contest_id and e.cell_version is not null) then
    snapshot := public.sync_legacy_projection(link.contest_id);
  end if;
  return public.sanitize_shared_round(snapshot);
end $function$;

CREATE OR REPLACE FUNCTION public.sync_capabilities(contest_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c public.contests;
BEGIN
 SELECT * INTO c FROM public.contests WHERE id=$1 FOR UPDATE;
 IF c.id IS NULL OR auth.uid() IS NULL OR NOT ((c.owner_id=auth.uid() AND NOT coalesce((auth.jwt()->>'is_anonymous')::boolean,false)) OR
 EXISTS(SELECT 1 FROM public.contest_memberships m WHERE m.contest_id=$1 AND m.user_id=auth.uid() AND m.status='approved')) THEN
 RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='FORBIDDEN'; END IF;
 RETURN jsonb_build_object('api_version',1,'contract','snapscore-sync-v1','protocol',c.protocol,'enabled',c.sync_enabled AND c.protocol=1 AND c.status='active','revision',c.sync_revision,'channel',jsonb_build_object('topic','snapscore:'||c.id::text,'private',true,'event','revision'));
END $$;

-- The optional spectator projection uses a JSON key lookup and automatically
-- omits the terminal field when the columns are removed.
ALTER TABLE public.contests DROP CONSTRAINT early_end_requires_ordinary_completed,
  DROP COLUMN ended_early_at, DROP COLUMN event_kind;
NOTIFY pgrst,'reload schema';
COMMIT;

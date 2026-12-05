-- Reviewable migration. Historical publishers did not distinguish a one-round
-- tournament from an ordinary round. Leave their kind NULL.
BEGIN;

ALTER TABLE public.contests
  ADD COLUMN event_kind text CHECK (event_kind IN ('ordinary','tournament')),
  ADD COLUMN ended_early_at timestamptz,
  ADD CONSTRAINT early_end_requires_ordinary_completed CHECK (
    ended_early_at IS NULL OR (event_kind IS NOT DISTINCT FROM 'ordinary' AND status='completed')
  );

CREATE FUNCTION public.guard_round_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.ended_early_at IS NOT NULL THEN RAISE EXCEPTION 'USE_END_ROUND_RPC' USING ERRCODE='42501'; END IF;
  ELSE
    IF NEW.event_kind IS DISTINCT FROM OLD.event_kind AND NEW.event_kind IS DISTINCT FROM 'tournament' THEN
      RAISE EXCEPTION 'EVENT_KIND_ALREADY_SET' USING ERRCODE='55000';
    END IF;
    IF OLD.ended_early_at IS NOT NULL AND
       (NEW.status IS DISTINCT FROM OLD.status OR NEW.ended_early_at IS DISTINCT FROM OLD.ended_early_at
        OR NEW.is_tournament IS DISTINCT FROM OLD.is_tournament OR NEW.current_round IS DISTINCT FROM OLD.current_round
        OR NEW.protocol IS DISTINCT FROM OLD.protocol OR NEW.course IS DISTINCT FROM OLD.course) THEN
      RAISE EXCEPTION 'ROUND_ENDED' USING ERRCODE='55000';
    END IF;
    IF NEW.ended_early_at IS DISTINCT FROM OLD.ended_early_at AND current_user NOT IN ('postgres','supabase_admin','service_role') THEN
      RAISE EXCEPTION 'USE_END_ROUND_RPC' USING ERRCODE='42501';
    END IF;
  END IF;
  IF NEW.is_tournament OR NEW.current_round>1 THEN NEW.event_kind:='tournament'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_round_identity BEFORE INSERT OR UPDATE ON public.contests
FOR EACH ROW EXECUTE FUNCTION public.guard_round_identity();

-- A bundle can replace its only group by inserting the replacement before
-- deleting the old one. Classify the committed structure, not transient rows.
CREATE FUNCTION public.remember_tournament_structure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c public.contests;
BEGIN
  SELECT * INTO c FROM public.contests WHERE id=NEW.contest_id FOR NO KEY UPDATE;
  IF c.id IS NOT NULL AND c.event_kind IS DISTINCT FROM 'tournament' AND
    (EXISTS(SELECT 1 FROM public.contest_rounds r WHERE r.contest_id=c.id AND r.round_number>1)
     OR EXISTS(SELECT 1 FROM public.contest_groups g WHERE g.contest_id=c.id GROUP BY g.round_id HAVING count(*)>1)) THEN
    UPDATE public.contests SET event_kind='tournament' WHERE id=c.id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER remember_tournament_round AFTER INSERT OR UPDATE OF round_number,contest_id ON public.contest_rounds
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.remember_tournament_structure();
CREATE CONSTRAINT TRIGGER remember_tournament_group AFTER INSERT OR UPDATE OF round_id,contest_id ON public.contest_groups
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.remember_tournament_structure();
UPDATE public.contests c SET event_kind='tournament' WHERE c.is_tournament OR c.current_round>1 OR
  EXISTS(SELECT 1 FROM public.contest_rounds r WHERE r.contest_id=c.id AND r.round_number>1) OR
  EXISTS(SELECT 1 FROM public.contest_groups g WHERE g.contest_id=c.id GROUP BY g.round_id HAVING count(*)>1);

-- An older host can try enrolling the same local UUID after a successful
-- watch-only end. Serialize both channels even when their contest IDs differ.
CREATE FUNCTION public.guard_ended_watch_enrollment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.protocol=1 AND (TG_OP='INSERT' OR OLD.protocol<>1) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.owner_id::text||':'||NEW.id::text,0));
    IF EXISTS(SELECT 1 FROM public.published_rounds w JOIN public.contests c ON c.id=w.contest_id
              WHERE w.owner_id=NEW.owner_id AND w.local_id=NEW.id::text AND c.ended_early_at IS NOT NULL) THEN
      RAISE EXCEPTION 'ROUND_ENDED' USING ERRCODE='55000';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_ended_watch_enrollment BEFORE INSERT OR UPDATE OF protocol ON public.contests
FOR EACH ROW EXECUTE FUNCTION public.guard_ended_watch_enrollment();

CREATE FUNCTION public.guard_ended_round_score() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  -- Score writers (including the optional one-hour correction RPC) serialize
  -- with the end on this same contest. Account erasure keeps its DELETE path.
  PERFORM 1 FROM public.contests c WHERE c.id=NEW.contest_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.contests c WHERE c.id=NEW.contest_id AND c.ended_early_at IS NOT NULL) THEN
    RAISE EXCEPTION 'ROUND_ENDED' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_ended_score_event BEFORE INSERT OR UPDATE OF strokes,action,hole,player_id,round_id,contest_id ON public.score_events
FOR EACH ROW EXECUTE FUNCTION public.guard_ended_round_score();
CREATE TRIGGER guard_ended_score_cache BEFORE UPDATE OF scores ON public.contest_players
FOR EACH ROW WHEN (OLD.scores IS DISTINCT FROM NEW.scores) EXECUTE FUNCTION public.guard_ended_round_score();

CREATE FUNCTION public.guard_ended_watch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c public.contests; redacted_names text[];
BEGIN
  IF TG_OP='UPDATE' AND OLD.contest_id<>NEW.contest_id AND EXISTS(SELECT 1 FROM public.contests x WHERE x.id=OLD.contest_id AND x.ended_early_at IS NOT NULL) THEN
    RAISE EXCEPTION 'ROUND_ENDED' USING ERRCODE='55000';
  END IF;
  SELECT * INTO c FROM public.contests x WHERE x.id=NEW.contest_id FOR UPDATE;
  IF c.protocol=0 AND c.ended_early_at IS NOT NULL THEN
    -- The service-only account erasure path may transfer ownership and replace
    -- existing names with its standard anonymous label. It cannot change a cell.
    IF TG_OP='UPDATE' AND NEW.owner_id=c.owner_id AND
       (to_jsonb(NEW)-'owner_id'-'snapshot')=(to_jsonb(OLD)-'owner_id'-'snapshot') THEN
      IF NEW.snapshot=OLD.snapshot THEN RETURN NEW; END IF;
      SELECT array_agg(p->>'displayName') INTO redacted_names
      FROM jsonb_array_elements(OLD.snapshot->'players') WITH ORDINALITY o(p,i)
      WHERE NEW.snapshot#>>ARRAY['players',(i-1)::text,'displayName']='Deleted player';
      IF NEW.snapshot=public.purge_rewrite_names(OLD.snapshot,redacted_names) THEN RETURN NEW; END IF;
    END IF;
    RAISE EXCEPTION 'ROUND_ENDED' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_ended_watch BEFORE INSERT OR UPDATE ON public.published_rounds
FOR EACH ROW EXECUTE FUNCTION public.guard_ended_watch();

CREATE OR REPLACE FUNCTION public.publish_shared_round(p_local_id text,p_snapshot jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  uid uuid:=auth.uid(); watch public.published_rounds; cid uuid; clean jsonb; ended timestamptz;
  kind text:=p_snapshot->>'eventKind';
BEGIN
  IF uid IS NULL OR coalesce((auth.jwt()->>'is_anonymous')::boolean,false) THEN RAISE EXCEPTION 'owner required'; END IF;
  IF p_local_id IS NULL OR length(p_local_id) NOT BETWEEN 1 AND 200 OR pg_column_size(p_snapshot)>100000 THEN RAISE EXCEPTION 'invalid snapshot'; END IF;
  IF kind NOT IN ('ordinary','tournament') THEN RAISE EXCEPTION 'INVALID_EVENT_KIND' USING ERRCODE='22023'; END IF;
  IF p_snapshot->>'completionReason'='ended_early' OR p_snapshot->'endedEarly'='true' THEN RAISE EXCEPTION 'USE_END_ROUND_RPC' USING ERRCODE='55000'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text||':'||p_local_id,0));
  IF EXISTS(SELECT 1 FROM public.contests c WHERE c.id::text=p_local_id AND c.owner_id=uid AND c.ended_early_at IS NOT NULL) THEN
    RAISE EXCEPTION 'ROUND_ENDED' USING ERRCODE='55000';
  END IF;
  SELECT c.id INTO cid FROM public.contests c JOIN public.published_rounds pr ON pr.contest_id=c.id
    WHERE pr.owner_id=uid AND pr.local_id=p_local_id AND c.owner_id=uid FOR UPDATE OF c;
  SELECT * INTO watch FROM public.published_rounds pr WHERE pr.owner_id=uid AND pr.local_id=p_local_id FOR UPDATE;
  clean:=public.sanitize_shared_round(p_snapshot);
  IF watch.contest_id IS NOT NULL THEN
    IF cid IS NULL THEN RAISE EXCEPTION 'owner required'; END IF;
    IF EXISTS(SELECT 1 FROM public.contests c WHERE c.id=cid AND c.ended_early_at IS NOT NULL) THEN
      RAISE EXCEPTION 'ROUND_ENDED' USING ERRCODE='55000';
    END IF;
    IF kind='tournament' THEN UPDATE public.contests SET is_tournament=true WHERE id=cid AND protocol=0 AND NOT is_tournament; END IF;
    ended:=watch.ended_at;
  ELSE
    INSERT INTO public.contests(owner_id,name,course,invite_code,event_kind,is_tournament)
      VALUES(uid,'Shared round','{}',public.allocate_join_code(),kind,coalesce(kind='tournament',false)) RETURNING id INTO cid;
  END IF;
  IF (clean->>'completed')::boolean AND ended IS NULL THEN ended:=now(); END IF;
  INSERT INTO public.published_rounds(contest_id,owner_id,local_id,snapshot,ended_at)
    VALUES(cid,uid,p_local_id,clean,ended)
    ON CONFLICT(contest_id) DO UPDATE SET snapshot=excluded.snapshot,ended_at=excluded.ended_at,updated_at=now();
  IF ended IS NOT NULL THEN UPDATE public.share_links SET expires_at=least(expires_at,ended+interval '7 days') WHERE contest_id=cid; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.sync_capabilities(contest_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c public.contests;
BEGIN
  SELECT * INTO c FROM public.contests WHERE id=$1 FOR UPDATE;
  IF c.id IS NULL OR auth.uid() IS NULL OR NOT ((c.owner_id=auth.uid() AND NOT coalesce((auth.jwt()->>'is_anonymous')::boolean,false)) OR
    EXISTS(SELECT 1 FROM public.contest_memberships m WHERE m.contest_id=$1 AND m.user_id=auth.uid() AND m.status='approved')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='42501';
  END IF;
  RETURN jsonb_build_object('api_version',1,'contract','snapscore-sync-v1','protocol',c.protocol,
    'enabled',c.sync_enabled AND c.protocol=1 AND c.status='active','revision',c.sync_revision,
    'event_kind',c.event_kind,'ended_early_at',c.ended_early_at,
    'channel',jsonb_build_object('topic','snapscore:'||c.id::text,'private',true,'event','revision'));
END $$;

-- Internal only. The caller holds the contest and owner/local-id publication locks.
CREATE FUNCTION public.seal_watch_round(cid uuid, clean jsonb, ended timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF clean->'settlementPending'='true' OR jsonb_array_length(clean->'players')=0 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(clean->'players') p WHERE jsonb_array_length(p->'scores')=0
      OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(p->'scores') s WHERE s::int=0)
  ) THEN clean:=clean||jsonb_build_object('games','[]'::jsonb,'settlementPending',true); END IF;
  UPDATE public.published_rounds SET ended_at=ended,updated_at=ended,
    snapshot=clean||jsonb_build_object('completed',true,'endedEarly',true,'completionReason','ended_early','endedAt',ended)
    WHERE contest_id=cid;
  UPDATE public.contests SET status='completed',ended_early_at=ended,sync_revision=sync_revision+1 WHERE id=cid;
  UPDATE public.share_links SET expires_at=least(expires_at,ended+interval '7 days') WHERE contest_id=cid;
END $$;

CREATE FUNCTION public.end_casual_round(contest_id uuid,expected_revision bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c public.contests; mirror public.contests; uid uuid:=auth.uid(); ended timestamptz;
BEGIN
  IF uid IS NULL OR coalesce((auth.jwt()->>'is_anonymous')::boolean,false) THEN RAISE EXCEPTION 'HOST_REQUIRED' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text||':'||$1::text,0));
  SELECT * INTO c FROM public.contests WHERE id=$1 FOR UPDATE;
  IF c.id IS NULL OR c.owner_id IS DISTINCT FROM uid THEN RAISE EXCEPTION 'HOST_REQUIRED' USING ERRCODE='42501'; END IF;
  IF c.protocol<>1 OR c.event_kind IS DISTINCT FROM 'ordinary' OR c.is_tournament OR c.current_round<>1
    OR NOT EXISTS(SELECT 1 FROM public.contest_rounds r WHERE r.contest_id=c.id AND r.round_number=1)
    OR (SELECT count(*) FROM public.contest_groups g WHERE g.contest_id=c.id)>1
    OR EXISTS(SELECT 1 FROM public.contest_rounds r WHERE r.contest_id=c.id AND r.round_number<>1)
    THEN RAISE EXCEPTION 'ORDINARY_ROUND_REQUIRED' USING ERRCODE='55000'; END IF;
  IF c.ended_early_at IS NULL THEN
    IF c.status<>'active' OR NOT c.sync_enabled THEN RAISE EXCEPTION 'ROUND_NOT_ACTIVE' USING ERRCODE='55000'; END IF;
    IF c.sync_revision IS DISTINCT FROM $2 THEN RAISE EXCEPTION 'REVISION_CONFLICT' USING ERRCODE='40001'; END IF;
    SELECT other.* INTO mirror FROM public.contests other JOIN public.published_rounds w ON w.contest_id=other.id
      WHERE w.owner_id=uid AND w.local_id=c.id::text AND other.id<>c.id FOR UPDATE OF other;
    IF mirror.id IS NOT NULL AND (mirror.owner_id IS DISTINCT FROM uid OR mirror.protocol<>0 OR mirror.event_kind='tournament' OR mirror.is_tournament) THEN
      RAISE EXCEPTION 'WATCH_CLASSIFICATION_CONFLICT' USING ERRCODE='55000';
    END IF;
    ended:=clock_timestamp();
    UPDATE public.contests SET status='completed',ended_early_at=ended,sync_revision=sync_revision+1 WHERE id=c.id RETURNING * INTO c;
    -- The optional web-scoring migration uses a separate finalization clock for
    -- ordinary full-card corrections. Early ending is permanently read-only.
    IF to_regclass('public.contest_finalizations') IS NOT NULL THEN
      EXECUTE 'DELETE FROM public.contest_finalizations WHERE contest_id=$1' USING c.id;
    END IF;
    IF mirror.id IS NOT NULL AND mirror.ended_early_at IS NULL THEN
      IF mirror.event_kind IS NULL THEN RAISE EXCEPTION 'WATCH_CLASSIFICATION_UNKNOWN' USING ERRCODE='55000'; END IF;
      -- The ledger has no trusted side-game facts. Withhold game results on this projection.
      PERFORM public.seal_watch_round(mirror.id,public.sync_legacy_projection(c.id)||jsonb_build_object('settlementPending',true),ended);
    END IF;
  END IF;
  RETURN jsonb_build_object('status','ended','revision',c.sync_revision,'ended_at',c.ended_early_at);
END $$;

CREATE FUNCTION public.end_published_round(p_local_id text,p_snapshot jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE uid uuid:=auth.uid(); c public.contests; watch public.published_rounds; ended timestamptz; clean jsonb;
BEGIN
  IF uid IS NULL OR coalesce((auth.jwt()->>'is_anonymous')::boolean,false) THEN RAISE EXCEPTION 'HOST_REQUIRED' USING ERRCODE='42501'; END IF;
  IF p_local_id IS NULL OR length(p_local_id) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'INVALID_LOCAL_ID' USING ERRCODE='22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text||':'||p_local_id,0));
  SELECT x.* INTO c FROM public.contests x JOIN public.published_rounds w ON w.contest_id=x.id
    WHERE w.owner_id=uid AND w.local_id=p_local_id FOR UPDATE OF x;
  IF c.id IS NULL OR c.owner_id IS DISTINCT FROM uid THEN RAISE EXCEPTION 'HOST_REQUIRED' USING ERRCODE='42501'; END IF;
  IF c.protocol<>0 OR c.event_kind IS DISTINCT FROM 'ordinary' OR c.is_tournament OR c.current_round<>1
    OR (SELECT count(*) FROM public.contest_groups g WHERE g.contest_id=c.id)>1
    OR EXISTS(SELECT 1 FROM public.contest_rounds r WHERE r.contest_id=c.id AND r.round_number<>1) THEN
    RAISE EXCEPTION 'ORDINARY_ROUND_REQUIRED' USING ERRCODE='55000'; END IF;
  IF c.ended_early_at IS NULL THEN
    IF EXISTS(SELECT 1 FROM public.contests x WHERE x.id::text=p_local_id AND x.owner_id=uid AND x.protocol=1) THEN
      RAISE EXCEPTION 'ENROLLED_ROUND_REQUIRED' USING ERRCODE='55000'; END IF;
    SELECT * INTO watch FROM public.published_rounds WHERE published_rounds.contest_id=c.id FOR UPDATE;
    IF c.status<>'active' OR watch.ended_at IS NOT NULL THEN RAISE EXCEPTION 'ROUND_NOT_ACTIVE' USING ERRCODE='55000'; END IF;
    IF p_snapshot IS NULL OR pg_column_size(p_snapshot)>100000 OR p_snapshot->>'eventKind' IS DISTINCT FROM 'ordinary' THEN
      RAISE EXCEPTION 'INVALID_FINAL_SNAPSHOT' USING ERRCODE='22023'; END IF;
    -- Reject malformed final cards instead of allowing the legacy sanitizer
    -- to drop a cell and shift every subsequent score onto the wrong hole.
    IF jsonb_typeof(p_snapshot->'players') IS DISTINCT FROM 'array' OR
       EXISTS(SELECT 1 FROM jsonb_array_elements(p_snapshot->'players') p WHERE jsonb_typeof(p->'scores') IS DISTINCT FROM 'array') THEN
      RAISE EXCEPTION 'INVALID_FINAL_SNAPSHOT' USING ERRCODE='22023';
    END IF;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_snapshot->'players') p WHERE jsonb_array_length(p->'scores')>18 OR
       EXISTS(SELECT 1 FROM jsonb_array_elements(p->'scores') v WHERE jsonb_typeof(v)<>'number' OR v::text !~ '^[0-9]{1,2}$')) THEN
      RAISE EXCEPTION 'INVALID_FINAL_SNAPSHOT' USING ERRCODE='22023';
    END IF;
    clean:=public.sanitize_shared_round(p_snapshot)||jsonb_build_object('settlementPending',coalesce(p_snapshot->'settlementPending'='true',false));
    ended:=clock_timestamp();
    PERFORM public.seal_watch_round(c.id,clean,ended);
  ELSE ended:=c.ended_early_at;
  END IF;
  SELECT * INTO watch FROM public.published_rounds w WHERE w.contest_id=c.id;
  RETURN jsonb_build_object('status','ended','ended_at',ended,'snapshot',watch.snapshot);
END $$;

-- Continue to revalidate the link under the contest lock on every read. Only
-- trusted terminal state may decorate the bounded, sanitized public projection.
CREATE OR REPLACE FUNCTION public.get_shared_round(p_token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE link public.share_links; c public.contests; snapshot jsonb; clean jsonb;
BEGIN
  IF p_token IS NULL OR p_token !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'invalid link'; END IF;
  SELECT x.* INTO c FROM public.contests x JOIN public.share_links l ON l.contest_id=x.id
    WHERE l.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex') FOR UPDATE OF x;
  SELECT * INTO link FROM public.share_links WHERE token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid link'; END IF;
  IF link.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'revoked link'; END IF;
  IF link.expires_at<=now() THEN RAISE EXCEPTION 'expired link'; END IF;
  SELECT r.snapshot INTO snapshot FROM public.published_rounds r WHERE r.contest_id=c.id;
  IF c.protocol=1 AND (c.ended_early_at IS NOT NULL OR EXISTS(SELECT 1 FROM public.score_events e WHERE e.contest_id=c.id AND e.cell_version IS NOT NULL)) THEN
    snapshot:=public.sync_legacy_projection(c.id);
  END IF;
  clean:=public.sanitize_shared_round(snapshot);
  IF c.ended_early_at IS NOT NULL THEN
    clean:=clean||jsonb_build_object('completed',true,'endedEarly',true,'completionReason','ended_early','endedAt',c.ended_early_at,
      'settlementPending',c.protocol=1 OR coalesce(snapshot->'settlementPending'='true',false));
  END IF;
  RETURN clean;
END $$;

-- The optional spectator RPC has a public projection which deliberately omits
-- sync capabilities. Existing installations keep their exact token checks,
-- fields, owner and grants. The pending web-links proposal also handles the
-- reverse installation order without requiring this migration to be replayed.
DO $upgrade$
DECLARE definition text; signature regprocedure:=to_regprocedure('public.spectator_board(text)');
        old_projection text:=$old$RETURN jsonb_build_object('contest_id',c.id$old$;
        public_projection text:=$new$RETURN jsonb_strip_nulls(jsonb_build_object('ended_early_at',to_jsonb(c)->'ended_early_at')) || jsonb_build_object('contest_id',c.id$new$;
BEGIN
  IF signature IS NOT NULL THEN
    SELECT pg_get_functiondef(signature) INTO definition;
    IF strpos(definition,public_projection)=0 THEN
      IF strpos(definition,old_projection)=0 THEN RAISE EXCEPTION 'UNRECOGNIZED_SPECTATOR_PROJECTION'; END IF;
      EXECUTE replace(definition,old_projection,public_projection);
    END IF;
  END IF;
END $upgrade$;

REVOKE ALL ON FUNCTION public.guard_round_identity(),public.remember_tournament_structure(),public.guard_ended_watch_enrollment(),public.guard_ended_round_score(),public.guard_ended_watch(),
 public.seal_watch_round(uuid,jsonb,timestamptz),public.end_casual_round(uuid,bigint),public.end_published_round(text,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.end_casual_round(uuid,bigint),public.end_published_round(text,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;

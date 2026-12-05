-- Apply after the selected sync/web proposals. Ordinary early ends can be
-- undone by their authenticated organizer. Resuming invalidates queued writes
-- without changing any stored score event or cell.
BEGIN;
ALTER TABLE public.contests
  ADD COLUMN last_early_end_at timestamptz,
  ADD COLUMN resumed_at timestamptz,
  ADD COLUMN resume_score_floor bigint NOT NULL DEFAULT 0,
  ADD CONSTRAINT resumed_ordinary_round CHECK (
    (resumed_at IS NULL AND last_early_end_at IS NULL AND resume_score_floor=0) OR
    (resumed_at IS NOT NULL AND last_early_end_at IS NOT NULL AND resumed_at>last_early_end_at
      AND resume_score_floor>0 AND resume_score_floor<=sync_revision)
  );

CREATE FUNCTION public.guard_resume_markers() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.resumed_at IS NULL AND NEW.last_early_end_at IS NULL AND NEW.resume_score_floor=0 THEN RETURN NEW; END IF;
  ELSIF (NEW.resumed_at,NEW.last_early_end_at,NEW.resume_score_floor)
        IS NOT DISTINCT FROM (OLD.resumed_at,OLD.last_early_end_at,OLD.resume_score_floor) THEN RETURN NEW;
  ELSIF current_user IN ('postgres','supabase_admin','service_role') AND
        OLD.status='completed' AND OLD.ended_early_at IS NOT NULL AND OLD.event_kind='ordinary' AND
        NEW.status='active' AND NEW.ended_early_at IS NULL AND NEW.last_early_end_at=OLD.ended_early_at AND
        NEW.resumed_at>OLD.ended_early_at AND NEW.resume_score_floor=NEW.sync_revision AND NEW.sync_revision>OLD.sync_revision THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'USE_RESUME_ROUND_RPC' USING ERRCODE='42501';
END $$;
CREATE TRIGGER guard_resume_markers BEFORE INSERT OR UPDATE ON public.contests
FOR EACH ROW EXECUTE FUNCTION public.guard_resume_markers();

-- The publication and end RPCs already hold this owner/local-id advisory
-- lock. A delayed snapshot uploaded by an older device has no generation.
CREATE FUNCTION public.check_watch_resume_generation(uid uuid, local_id text, snapshot jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE generation timestamptz; supplied timestamptz;
BEGIN
  SELECT max(c.resumed_at) INTO generation FROM public.contests c WHERE c.owner_id=uid AND c.id IN (
    CASE WHEN local_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN local_id::uuid END,
    (SELECT w.contest_id FROM public.published_rounds w WHERE w.owner_id=uid AND w.local_id=$2));
  IF generation IS NULL THEN RETURN; END IF;
  BEGIN supplied:=(snapshot->>'resumedAt')::timestamptz;
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN supplied:=NULL; END;
  IF supplied IS DISTINCT FROM generation THEN RAISE EXCEPTION 'STALE_ROUND_GENERATION' USING ERRCODE='40001'; END IF;
END $$;

-- Restore a matching row while its caller holds the contest and locator
-- locks. Do not extend or revive existing spectator-link expirations.
CREATE FUNCTION public.resume_early_record(cid uuid, ended timestamptz, resumed timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c public.contests; next_version bigint;
BEGIN
  SELECT * INTO STRICT c FROM public.contests WHERE id=cid FOR UPDATE;
  IF c.status<>'completed' OR c.ended_early_at IS DISTINCT FROM ended OR ended IS NULL OR
     c.event_kind IS DISTINCT FROM 'ordinary' OR c.is_tournament OR c.current_round<>1 OR
     EXISTS(SELECT 1 FROM public.contest_rounds r WHERE r.contest_id=cid AND r.round_number<>1) OR
     (SELECT count(*) FROM public.contest_groups g WHERE g.contest_id=cid)>1 THEN
    RAISE EXCEPTION 'EARLY_END_CONFLICT' USING ERRCODE='40001';
  END IF;
  SELECT greatest(c.sync_revision,coalesce(max(e.cell_version),0))+1 INTO next_version FROM public.score_events e WHERE e.contest_id=cid;
  UPDATE public.contests SET status='active',ended_early_at=NULL,last_early_end_at=ended,
    resumed_at=resumed,sync_revision=next_version,resume_score_floor=next_version WHERE id=cid;
  -- Closed or pending flags are not accepted scores. Old proposals cannot
  -- be delivered by a stale resolve request in the next scoring generation.
  IF to_regclass('public.score_flags') IS NOT NULL THEN
    EXECUTE 'UPDATE public.score_flags SET status=''reconciled'',resolved_by=$2,resolved_at=$3 WHERE contest_id=$1 AND status=''pending'''
      USING cid,c.owner_id,resumed;
  END IF;
  IF c.protocol=0 THEN
    UPDATE public.published_rounds w SET ended_at=NULL,updated_at=resumed,
      snapshot=(w.snapshot-ARRAY['endedEarly','completionReason','endedAt','settlementPending']) ||
               jsonb_build_object('completed',false,'resumedAt',resumed)
      WHERE w.contest_id=cid;
  END IF;
END $$;

CREATE FUNCTION public.resume_early_request(cid uuid, local_id text, expected_end timestamptz, expected_revision bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE uid uuid:=auth.uid(); c public.contests; mirror public.contests; resumed timestamptz; result jsonb;
BEGIN
  IF uid IS NULL OR coalesce((auth.jwt()->>'is_anonymous')::boolean,false) THEN RAISE EXCEPTION 'HOST_REQUIRED' USING ERRCODE='42501'; END IF;
  IF expected_end IS NULL OR (cid IS NULL)=(local_id IS NULL) OR
    (cid IS NOT NULL AND (expected_revision IS NULL OR expected_revision<0)) OR
    (local_id IS NOT NULL AND length(local_id) NOT BETWEEN 1 AND 200) THEN RAISE EXCEPTION 'INVALID_RESUME' USING ERRCODE='22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text||':'||coalesce(cid::text,local_id),0));
  IF cid IS NOT NULL THEN
    SELECT * INTO c FROM public.contests WHERE id=cid FOR UPDATE;
  ELSE
    SELECT x.* INTO c FROM public.contests x JOIN public.published_rounds w ON w.contest_id=x.id
      WHERE w.owner_id=uid AND w.local_id=$2 FOR UPDATE OF x;
  END IF;
  IF c.id IS NULL OR c.owner_id IS DISTINCT FROM uid THEN RAISE EXCEPTION 'HOST_REQUIRED' USING ERRCODE='42501'; END IF;
  IF c.event_kind IS DISTINCT FROM 'ordinary' OR c.is_tournament OR c.current_round<>1 OR
    (cid IS NOT NULL AND (c.protocol<>1 OR NOT c.sync_enabled OR NOT EXISTS(SELECT 1 FROM public.contest_rounds r WHERE r.contest_id=c.id AND r.round_number=1))) OR
    (local_id IS NOT NULL AND c.protocol<>0) OR
    EXISTS(SELECT 1 FROM public.contest_rounds r WHERE r.contest_id=c.id AND r.round_number<>1) OR
    (SELECT count(*) FROM public.contest_groups g WHERE g.contest_id=c.id)>1 THEN
    RAISE EXCEPTION 'ORDINARY_ROUND_REQUIRED' USING ERRCODE='55000'; END IF;
  IF local_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.contests x WHERE x.id::text=$2 AND x.owner_id=uid AND x.protocol=1) THEN
    RAISE EXCEPTION 'ENROLLED_ROUND_REQUIRED' USING ERRCODE='55000'; END IF;
  IF c.status='completed' AND c.ended_early_at=expected_end THEN
    IF cid IS NOT NULL AND c.sync_revision<>expected_revision THEN RAISE EXCEPTION 'REVISION_CONFLICT' USING ERRCODE='40001'; END IF;
    resumed:=greatest(clock_timestamp(),expected_end+interval '1 microsecond');
    PERFORM public.resume_early_record(c.id,expected_end,resumed);
    IF cid IS NOT NULL THEN
      SELECT x.* INTO mirror FROM public.contests x JOIN public.published_rounds w ON w.contest_id=x.id
        WHERE w.owner_id=uid AND w.local_id=cid::text AND x.id<>cid FOR UPDATE OF x;
      IF mirror.id IS NOT NULL THEN
        IF mirror.owner_id IS DISTINCT FROM uid OR mirror.protocol<>0 THEN RAISE EXCEPTION 'WATCH_CLASSIFICATION_CONFLICT' USING ERRCODE='55000'; END IF;
        PERFORM public.resume_early_record(mirror.id,expected_end,resumed);
      END IF;
    END IF;
    SELECT * INTO c FROM public.contests x WHERE x.id=c.id;
  ELSIF c.status IS DISTINCT FROM 'active' OR c.ended_early_at IS NOT NULL OR c.last_early_end_at IS DISTINCT FROM expected_end OR
    (local_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.published_rounds w WHERE w.contest_id=c.id AND w.ended_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'EARLY_END_CONFLICT' USING ERRCODE='40001';
  END IF;
  result:=jsonb_build_object('status','active','previous_ended_at',c.last_early_end_at,'resumed_at',c.resumed_at,'revision',c.sync_revision);
  IF local_id IS NOT NULL THEN
    result:=result||jsonb_build_object('snapshot',(SELECT w.snapshot||jsonb_build_object('resumedAt',c.resumed_at) FROM public.published_rounds w WHERE w.contest_id=c.id));
  END IF;
  RETURN result;
END $$;

CREATE FUNCTION public.resume_casual_round(contest_id uuid, expected_ended_at timestamptz, expected_revision bigint) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT public.resume_early_request($1,NULL,$2,$3);
$$;
CREATE FUNCTION public.resume_published_round(p_local_id text, p_expected_ended_at timestamptz) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT public.resume_early_request(NULL,$1,$2,NULL);
$$;
REVOKE ALL ON FUNCTION public.guard_resume_markers(),public.check_watch_resume_generation(uuid,text,jsonb),
 public.resume_early_record(uuid,timestamptz,timestamptz),public.resume_early_request(uuid,text,timestamptz,bigint),
 public.resume_casual_round(uuid,timestamptz,bigint),public.resume_published_round(text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.resume_casual_round(uuid,timestamptz,bigint),public.resume_published_round(text,timestamptz) TO authenticated;

-- These end names are feature negotiation: a client promising the organizer
-- an undo sends neither a legacy end nor an optimistic success on older SQL.
CREATE FUNCTION public.end_resumable_casual_round(contest_id uuid, expected_revision bigint) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$ SELECT public.end_casual_round($1,$2) $$;
CREATE FUNCTION public.end_resumable_published_round(p_local_id text, p_snapshot jsonb) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$ SELECT public.end_published_round($1,$2) $$;
REVOKE ALL ON FUNCTION public.end_resumable_casual_round(uuid,bigint),public.end_resumable_published_round(text,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.end_resumable_casual_round(uuid,bigint),public.end_resumable_published_round(text,jsonb) TO authenticated;

-- Apply the focused changes to the installed version of optional web/sync RPCs.
-- Abort on an unknown definition instead of replacing its permissions or logic.
CREATE OR REPLACE FUNCTION pg_temp.edit_resume_rpc(sig text, old_text text, new_text text, optional boolean) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE target regprocedure:=to_regprocedure('public.'||sig); definition text;
BEGIN
  IF target IS NULL AND optional THEN RETURN; END IF;
  SELECT pg_get_functiondef(target) INTO definition;
  IF definition IS NULL OR (length(definition)-length(replace(definition,old_text,'')))<>length(old_text) THEN
    RAISE EXCEPTION 'Unrecognized definition of %',sig;
  END IF;
  EXECUTE replace(definition,old_text,new_text);
END $$;
SELECT pg_temp.edit_resume_rpc('guard_round_identity()',
$before$IF OLD.ended_early_at IS NOT NULL AND
$before$,
$after$IF OLD.ended_early_at IS NOT NULL AND NOT (
       current_user IN ('postgres','supabase_admin','service_role') AND NEW.status='active' AND NEW.ended_early_at IS NULL
       AND NEW.last_early_end_at IS NOT DISTINCT FROM OLD.ended_early_at AND NEW.resumed_at>OLD.ended_early_at
       AND NEW.sync_revision>OLD.sync_revision AND NEW.resume_score_floor=NEW.sync_revision
       AND (NEW.event_kind,NEW.is_tournament,NEW.current_round,NEW.protocol,NEW.course)
         IS NOT DISTINCT FROM (OLD.event_kind,OLD.is_tournament,OLD.current_round,OLD.protocol,OLD.course)) AND
$after$, false);
SELECT pg_temp.edit_resume_rpc('guard_ended_round_score()',
$before$  RETURN NEW;$before$,
$after$  -- Protect the table even if a future optional scorer uses an older version calculation.
  IF TG_TABLE_NAME='score_events' AND TG_OP='INSERT' THEN
    IF NEW.cell_version IS NOT NULL AND EXISTS(SELECT 1 FROM public.contests c
        WHERE c.id=NEW.contest_id AND c.resume_score_floor>0 AND NEW.cell_version<=c.resume_score_floor) THEN
      RAISE EXCEPTION 'STALE_SCORE_GENERATION' USING ERRCODE='40001';
    END IF;
  END IF;
  RETURN NEW;$after$, false);
SELECT pg_temp.edit_resume_rpc('sync_capabilities(uuid)',
$before$'event_kind',c.event_kind,'ended_early_at',c.ended_early_at,$before$,
$after$'event_kind',c.event_kind,'ended_early_at',c.ended_early_at,
    'can_resume_early_end',true,'last_early_end_at',c.last_early_end_at,'resumed_at',c.resumed_at,$after$, false);
SELECT pg_temp.edit_resume_rpc('submit_score(uuid,uuid,uuid,integer,text,integer,bigint,uuid,text,bigint)',
$before$version := coalesce(cell.cell_version,0);$before$,
$after$version := greatest(coalesce(cell.cell_version,0),c.resume_score_floor);
 -- A pre-resume operation cannot even reserve group-card ownership on the web.
 IF c.resume_score_floor>0 AND $7<c.resume_score_floor THEN
   answer:=jsonb_build_object('status','conflict','version',version,'strokes',cell.strokes,'revision',c.sync_revision);
   INSERT INTO public.operation_receipts(actor,op_id,request_hash,contest_id,result) VALUES(uid,$8,fingerprint,$1,answer);
   RETURN answer;
 END IF;$after$, false);
SELECT pg_temp.edit_resume_rpc('fetch_snapshot(uuid,bigint)',
$before$coalesce(e.cell_version,0)$before$,
$after$greatest(coalesce(e.cell_version,0),c.resume_score_floor)$after$, false);
SELECT pg_temp.edit_resume_rpc('spectator_board(text)',
$before$coalesce(e.cell_version,0)$before$,
$after$greatest(coalesce(e.cell_version,0),c.resume_score_floor)$after$, true);
SELECT pg_temp.edit_resume_rpc('resolve_score_flag(uuid,boolean)',
$before$coalesce(max(e.cell_version),0)$before$,
$after$greatest(coalesce(max(e.cell_version),0),c.resume_score_floor)$after$, true);
SELECT pg_temp.edit_resume_rpc('end_casual_round(uuid,bigint)',
$before$ended:=clock_timestamp();$before$,
$after$ended:=greatest(clock_timestamp(),c.resumed_at+interval '1 microsecond');$after$, false);
SELECT pg_temp.edit_resume_rpc('end_published_round(text,jsonb)',
$before$ended:=clock_timestamp();$before$,
$after$ended:=greatest(clock_timestamp(),c.resumed_at+interval '1 microsecond');$after$, false);
SELECT pg_temp.edit_resume_rpc('end_casual_round(uuid,bigint)',
$before$  IF c.ended_early_at IS NULL THEN$before$,
$after$  IF c.resumed_at IS NOT NULL AND ($2 IS NULL OR $2<c.resume_score_floor) THEN
    RAISE EXCEPTION 'REVISION_CONFLICT' USING ERRCODE='40001';
  END IF;
  IF c.ended_early_at IS NULL THEN$after$, false);
SELECT pg_temp.edit_resume_rpc('end_published_round(text,jsonb)',
$before$  IF c.ended_early_at IS NULL THEN$before$,
$after$  PERFORM public.check_watch_resume_generation(uid,p_local_id,p_snapshot);
  IF c.ended_early_at IS NULL THEN$after$, false);
SELECT pg_temp.edit_resume_rpc('publish_shared_round(text,jsonb)',
$before$  IF EXISTS(SELECT 1 FROM public.contests c WHERE c.id::text=p_local_id$before$,
$after$  PERFORM public.check_watch_resume_generation(uid,p_local_id,p_snapshot);
  IF EXISTS(SELECT 1 FROM public.contests c WHERE c.id::text=p_local_id$after$, false);
SELECT pg_temp.edit_resume_rpc('get_shared_round(text)',
$before$  clean:=public.sanitize_shared_round(snapshot);$before$,
$after$  -- A distinct watch mirror of an enrolled, resumed round follows the accepted ledger.
  IF c.protocol=0 AND c.resumed_at IS NOT NULL AND c.ended_early_at IS NULL THEN
    SELECT coalesce((SELECT public.sync_legacy_projection(enrolled.id)
      FROM public.published_rounds w JOIN public.contests enrolled ON enrolled.id::text=w.local_id AND enrolled.owner_id=w.owner_id
      WHERE w.contest_id=c.id AND enrolled.protocol=1),snapshot) INTO snapshot;
  END IF;
  clean:=public.sanitize_shared_round(snapshot);
  IF c.resumed_at IS NOT NULL THEN clean:=clean||jsonb_build_object('resumedAt',c.resumed_at); END IF;$after$, false);
SELECT pg_temp.edit_resume_rpc('sync_revision_hint()',
$before$ IF NEW.protocol=1 AND NEW.sync_revision<>OLD.sync_revision THEN$before$,
$after$ IF NEW.protocol=1 AND NEW.resumed_at IS DISTINCT FROM OLD.resumed_at AND NEW.status='active' THEN
  UPDATE public.published_rounds SET ended_at=NULL,snapshot=public.sync_legacy_projection(NEW.id) WHERE contest_id=NEW.id;
 END IF;
 IF NEW.protocol=1 AND NEW.sync_revision<>OLD.sync_revision THEN$after$, false);
SELECT pg_temp.edit_resume_rpc('guard_sync_legacy()',
$before$ IF p=1 THEN$before$,
$after$ IF p=1 THEN
  IF TG_OP='UPDATE' AND pg_trigger_depth()>1 AND NEW.ended_at IS NULL AND OLD.ended_at IS NOT NULL AND
   (to_jsonb(NEW)-'snapshot'-'ended_at')=(to_jsonb(OLD)-'snapshot'-'ended_at') AND NEW.snapshot=public.sync_legacy_projection(cid)
   AND EXISTS(SELECT 1 FROM public.contests c WHERE c.id=cid AND c.status='active' AND c.resumed_at IS NOT NULL)
   THEN RETURN NEW; END IF;$after$, false);
NOTIFY pgrst,'reload schema';
COMMIT;

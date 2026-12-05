-- Once play has resumed, keep the generation fences and receipts. Rolling
-- them back would allow a delayed publication or unversioned score to win.
BEGIN;
LOCK TABLE public.contests IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.contests WHERE resumed_at IS NOT NULL) THEN
   RAISE EXCEPTION 'ROUND_RESUME_HISTORY_EXISTS' USING ERRCODE='55000';
 END IF;
END $$;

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
SELECT pg_temp.edit_resume_rpc('guard_sync_legacy()',
$before$ IF p=1 THEN
  IF TG_OP='UPDATE' AND pg_trigger_depth()>1 AND NEW.ended_at IS NULL AND OLD.ended_at IS NOT NULL AND
   (to_jsonb(NEW)-'snapshot'-'ended_at')=(to_jsonb(OLD)-'snapshot'-'ended_at') AND NEW.snapshot=public.sync_legacy_projection(cid)
   AND EXISTS(SELECT 1 FROM public.contests c WHERE c.id=cid AND c.status='active' AND c.resumed_at IS NOT NULL)
   THEN RETURN NEW; END IF;$before$,
$after$ IF p=1 THEN$after$, false);
SELECT pg_temp.edit_resume_rpc('sync_revision_hint()',
$before$ IF NEW.protocol=1 AND NEW.resumed_at IS DISTINCT FROM OLD.resumed_at AND NEW.status='active' THEN
  UPDATE public.published_rounds SET ended_at=NULL,snapshot=public.sync_legacy_projection(NEW.id) WHERE contest_id=NEW.id;
 END IF;
 IF NEW.protocol=1 AND NEW.sync_revision<>OLD.sync_revision THEN$before$,
$after$ IF NEW.protocol=1 AND NEW.sync_revision<>OLD.sync_revision THEN$after$, false);
SELECT pg_temp.edit_resume_rpc('get_shared_round(text)',
$before$  -- A distinct watch mirror of an enrolled, resumed round follows the accepted ledger.
  IF c.protocol=0 AND c.resumed_at IS NOT NULL AND c.ended_early_at IS NULL THEN
    SELECT coalesce((SELECT public.sync_legacy_projection(enrolled.id)
      FROM public.published_rounds w JOIN public.contests enrolled ON enrolled.id::text=w.local_id AND enrolled.owner_id=w.owner_id
      WHERE w.contest_id=c.id AND enrolled.protocol=1),snapshot) INTO snapshot;
  END IF;
  clean:=public.sanitize_shared_round(snapshot);
  IF c.resumed_at IS NOT NULL THEN clean:=clean||jsonb_build_object('resumedAt',c.resumed_at); END IF;$before$,
$after$  clean:=public.sanitize_shared_round(snapshot);$after$, false);
SELECT pg_temp.edit_resume_rpc('publish_shared_round(text,jsonb)',
$before$  PERFORM public.check_watch_resume_generation(uid,p_local_id,p_snapshot);
  IF EXISTS(SELECT 1 FROM public.contests c WHERE c.id::text=p_local_id$before$,
$after$  IF EXISTS(SELECT 1 FROM public.contests c WHERE c.id::text=p_local_id$after$, false);
SELECT pg_temp.edit_resume_rpc('end_published_round(text,jsonb)',
$before$  PERFORM public.check_watch_resume_generation(uid,p_local_id,p_snapshot);
  IF c.ended_early_at IS NULL THEN$before$,
$after$  IF c.ended_early_at IS NULL THEN$after$, false);
SELECT pg_temp.edit_resume_rpc('end_casual_round(uuid,bigint)',
$before$  IF c.resumed_at IS NOT NULL AND ($2 IS NULL OR $2<c.resume_score_floor) THEN
    RAISE EXCEPTION 'REVISION_CONFLICT' USING ERRCODE='40001';
  END IF;
  IF c.ended_early_at IS NULL THEN$before$,
$after$  IF c.ended_early_at IS NULL THEN$after$, false);
SELECT pg_temp.edit_resume_rpc('end_published_round(text,jsonb)',
$before$ended:=greatest(clock_timestamp(),c.resumed_at+interval '1 microsecond');$before$,
$after$ended:=clock_timestamp();$after$, false);
SELECT pg_temp.edit_resume_rpc('end_casual_round(uuid,bigint)',
$before$ended:=greatest(clock_timestamp(),c.resumed_at+interval '1 microsecond');$before$,
$after$ended:=clock_timestamp();$after$, false);
SELECT pg_temp.edit_resume_rpc('resolve_score_flag(uuid,boolean)',
$before$greatest(coalesce(max(e.cell_version),0),c.resume_score_floor)$before$,
$after$coalesce(max(e.cell_version),0)$after$, true);
SELECT pg_temp.edit_resume_rpc('spectator_board(text)',
$before$greatest(coalesce(e.cell_version,0),c.resume_score_floor)$before$,
$after$coalesce(e.cell_version,0)$after$, true);
SELECT pg_temp.edit_resume_rpc('fetch_snapshot(uuid,bigint)',
$before$greatest(coalesce(e.cell_version,0),c.resume_score_floor)$before$,
$after$coalesce(e.cell_version,0)$after$, false);
SELECT pg_temp.edit_resume_rpc('submit_score(uuid,uuid,uuid,integer,text,integer,bigint,uuid,text,bigint)',
$before$version := greatest(coalesce(cell.cell_version,0),c.resume_score_floor);
 -- A pre-resume operation cannot even reserve group-card ownership on the web.
 IF c.resume_score_floor>0 AND $7<c.resume_score_floor THEN
   answer:=jsonb_build_object('status','conflict','version',version,'strokes',cell.strokes,'revision',c.sync_revision);
   INSERT INTO public.operation_receipts(actor,op_id,request_hash,contest_id,result) VALUES(uid,$8,fingerprint,$1,answer);
   RETURN answer;
 END IF;$before$,
$after$version := coalesce(cell.cell_version,0);$after$, false);
SELECT pg_temp.edit_resume_rpc('sync_capabilities(uuid)',
$before$'event_kind',c.event_kind,'ended_early_at',c.ended_early_at,
    'can_resume_early_end',true,'last_early_end_at',c.last_early_end_at,'resumed_at',c.resumed_at,$before$,
$after$'event_kind',c.event_kind,'ended_early_at',c.ended_early_at,$after$, false);
SELECT pg_temp.edit_resume_rpc('guard_ended_round_score()',
$before$  -- Protect the table even if a future optional scorer uses an older version calculation.
  IF TG_TABLE_NAME='score_events' AND TG_OP='INSERT' THEN
    IF NEW.cell_version IS NOT NULL AND EXISTS(SELECT 1 FROM public.contests c
        WHERE c.id=NEW.contest_id AND c.resume_score_floor>0 AND NEW.cell_version<=c.resume_score_floor) THEN
      RAISE EXCEPTION 'STALE_SCORE_GENERATION' USING ERRCODE='40001';
    END IF;
  END IF;
  RETURN NEW;$before$,
$after$  RETURN NEW;$after$, false);
SELECT pg_temp.edit_resume_rpc('guard_round_identity()',
$before$IF OLD.ended_early_at IS NOT NULL AND NOT (
       current_user IN ('postgres','supabase_admin','service_role') AND NEW.status='active' AND NEW.ended_early_at IS NULL
       AND NEW.last_early_end_at IS NOT DISTINCT FROM OLD.ended_early_at AND NEW.resumed_at>OLD.ended_early_at
       AND NEW.sync_revision>OLD.sync_revision AND NEW.resume_score_floor=NEW.sync_revision
       AND (NEW.event_kind,NEW.is_tournament,NEW.current_round,NEW.protocol,NEW.course)
         IS NOT DISTINCT FROM (OLD.event_kind,OLD.is_tournament,OLD.current_round,OLD.protocol,OLD.course)) AND
$before$,
$after$IF OLD.ended_early_at IS NOT NULL AND
$after$, false);

DROP TRIGGER guard_resume_markers ON public.contests;
DROP FUNCTION public.resume_casual_round(uuid,timestamptz,bigint),public.resume_published_round(text,timestamptz),
 public.end_resumable_casual_round(uuid,bigint),public.end_resumable_published_round(text,jsonb),
 public.resume_early_request(uuid,text,timestamptz,bigint),public.resume_early_record(uuid,timestamptz,timestamptz),
 public.check_watch_resume_generation(uuid,text,jsonb),public.guard_resume_markers();
ALTER TABLE public.contests DROP CONSTRAINT resumed_ordinary_round,
 DROP COLUMN last_early_end_at,DROP COLUMN resumed_at,DROP COLUMN resume_score_floor;
NOTIFY pgrst,'reload schema';
COMMIT;

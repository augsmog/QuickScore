# Apply both proposed web files to a throwaway local PostgreSQL, roll back, apply again, run the server suites,
# and check the rollback leaves earlier members alone. Usage (as root, PostgreSQL 16 or 17 installed):
#   bash e2e/web-links/rehearse-rollback.sh "$PWD"      (from scoresnap/)
# Touches nothing hosted. Written for the Linux container it was used in (runs the server as user postgres).
set -euo pipefail
app=$1; here=$app/e2e/web-links
export PATH="$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1):$PATH"
work=$(mktemp -d "${TMPDIR:-/tmp}/reh-XXXXXX"); port=54778; url="postgresql://postgres@127.0.0.1:$port/postgres"
as_pg() { runuser -u postgres -- "$@"; }
trap 'as_pg pg_ctl -D "$work/db" -m immediate -w stop >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
mkdir -p "$work/sql" && cp -R "$app/supabase/migrations" "$app/supabase/proposed" "$app/supabase/rollbacks" "$app/supabase/schema-drift/offline-bootstrap.sql" "$here/stubs.sql" "$work/sql/"
sed -i -E 's/, MAINTAIN//g; s/MAINTAIN, //g' "$work"/sql/migrations/*.sql "$work"/sql/proposed/*.sql "$work"/sql/rollbacks/*.sql
chown -R postgres "$work"; chmod 755 "$work"
as_pg initdb -D "$work/db" -U postgres -A trust >/dev/null
as_pg pg_ctl -D "$work/db" -l "$work/server.log" -o "-k $work -h 127.0.0.1 -p $port" -w start >/dev/null
q() { psql "$url" -X -q -v ON_ERROR_STOP=1 "$@"; }
q -f "$work/sql/offline-bootstrap.sql" >/dev/null 2>&1; q -f "$work/sql/stubs.sql" >/dev/null 2>&1
for m in "$work"/sql/migrations/*.sql; do q -f "$m" >/dev/null 2>&1; done
for p in 20261031230000_restore_game_settings 20261101020000_owner_discovery 20261101190000_owner_invite_snapshot 20261128000000_web_player_links; do q -f "$work/sql/proposed/$p.sql" >/dev/null 2>&1; done

fail=0
bad() { echo "FAILED: $*"; fail=1; }
good() { echo "ok: $*"; }
check() { if [ "$2" = "$3" ]; then good "$1 ($2)"; else bad "$1: expected '$3', got '$2'"; fi; }
ORIG=16712b9d8713a846eb83585b4e6ad714; AFTER=f74708e509c419e0f7aab93e40f97bc9; SUB_BEFORE=b772aa7aaa048cecda62bbc6ba23bf95; SUB_AFTER=d3b8758c06e5ed0a624ffaf8adf215b1
purge() { q -Atc "select md5(prosrc) from pg_proc where proname='purge_account'"; }
sub() { q -Atc "select md5(prosrc) from pg_proc where oid='public.submit_score(uuid,uuid,uuid,integer,text,integer,bigint,uuid,text,bigint)'::regprocedure"; }
# The links file is applied above (it carries the succession change). Check, then the score rules.
check "links file applied: purge_account is the reviewed body" "$(purge)" "$AFTER"
q -f "$work/sql/proposed/20261128010000_web_score_rules.sql" >/dev/null || bad "score rules did not apply"
check "score rules applied: submit_score" "$(sub)" "$SUB_AFTER"
# The links rollback must refuse while the score rules are applied, with exactly this message.
err=$(q -f "$work/sql/rollbacks/20261128000000_web_player_links.sql" 2>&1 >/dev/null | grep -o 'Roll back 20261128010000_web_score_rules.sql first' | head -1 || true)
check "links rollback refuses while the score rules are applied, with the exact message" "$err" "Roll back 20261128010000_web_score_rules.sql first"
check "that refusal changed nothing: purge_account" "$(purge)" "$AFTER"
# Suites. Any failure fails the rehearsal.
for t in m4b-api m3-acl m5-security guest-write-guard legacy-compatibility web-player-links web-score-rules web-review-findings web-purge-cut purge-account; do
  f="$app/supabase/tests/$t.sql"; [ -f "$f" ] || { bad "missing suite $t"; continue; }
  if q -f "$f" >"$work/t.log" 2>&1; then good "suite $t"; else bad "suite $t"; tail -3 "$work/t.log"; fi
done
# Apply, roll back, apply again.
q -f "$work/sql/rollbacks/20261128010000_web_score_rules.sql" >/dev/null || bad "score rules rollback"
check "score rules rolled back: submit_score" "$(sub)" "$SUB_BEFORE"
q -f "$work/sql/rollbacks/20261128000000_web_player_links.sql" >/dev/null || bad "links rollback"
check "links rolled back: purge_account is production's again" "$(purge)" "$ORIG"
q -Atc "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname in ('player_links','player_link_members','group_card_hosts','score_flags','contest_finalizations','card_reopens','watch_code_members')" | { read n; check "no new tables left" "$n" 0; }
q -Atc "select count(*) from information_schema.columns where table_name='contest_memberships' and column_name='grant_source'" | { read n; check "grant_source column removed" "$n" 0; }
q -f "$work/sql/proposed/20261128000000_web_player_links.sql" >/dev/null || bad "links did not apply again"
q -f "$work/sql/proposed/20261128010000_web_score_rules.sql" >/dev/null || bad "score rules did not apply again"
check "applied again: purge_account" "$(purge)" "$AFTER"
# Finding 1 of review 476a5d14: after a full rollback no link or code entrant, current or removed, may be left as a member
# the old succession rule would pick; members who were there before must survive.
tok=$(q -f "$app/e2e/web-links/seed.sql" -At | tail -1)
C=72000000-0000-4000-8000-000000000001; OWN=71000000-0000-4000-8000-000000000001
q -c "insert into auth.users(id,is_anonymous) values('7a000000-0000-4000-8000-000000000001',false),('7a000000-0000-4000-8000-000000000002',true),('7a000000-0000-4000-8000-000000000003',false),('7a000000-0000-4000-8000-000000000004',true),('7a000000-0000-4000-8000-000000000005',true);
insert into public.contest_memberships(contest_id,user_id,role,player_id,status) values('$C','7a000000-0000-4000-8000-000000000001','viewer',null,'approved'),('$C','7a000000-0000-4000-8000-000000000003','scorer',null,'approved');
insert into public.round_scorer_scopes(contest_id,round_id,group_id,user_id,status) select a.contest_id,a.round_id,a.group_id,'7a000000-0000-4000-8000-000000000003','approved' from public.round_player_assignments a where a.contest_id='$C' limit 1;"
as_user() { echo "begin; set local role authenticated; set local request.jwt.claims='{\"sub\":\"$1\",\"is_anonymous\":$2,\"role\":\"authenticated\"}'; $3 commit;"; }
code=$(q -Atc "select invite_code from public.contests where id='$C'")
as_user 7a000000-0000-4000-8000-000000000002 true "select public.watch_code('$code');" | q -At >/dev/null || bad "watch by code"
as_user 7a000000-0000-4000-8000-000000000004 true "select public.join_player_link('$tok','73000000-0000-4000-8000-000000000001');" | q -At >/dev/null || bad "link entrant 4 joins"
as_user 7a000000-0000-4000-8000-000000000005 true "select public.join_player_link('$tok','73000000-0000-4000-8000-000000000002');" | q -At >/dev/null || bad "link entrant 5 joins"
as_user $OWN false "select public.revoke_membership('$C','7a000000-0000-4000-8000-000000000005');" | q -At >/dev/null || bad "Remove entrant 5"
q -Atc "select string_agg(user_id::text||'='||coalesce(grant_source,'app')||'/'||status, ' ' order by user_id) from public.contest_memberships where contest_id='$C' and user_id::text like '7a%'"
q -f "$work/sql/rollbacks/20261128010000_web_score_rules.sql" >/dev/null || bad "score rules rollback (2)"
q -f "$work/sql/rollbacks/20261128000000_web_player_links.sql" >/dev/null || bad "links rollback (2)"
check "after the full rollback the code watcher, the current entrant and the removed entrant are gone" "$(q -Atc "select count(*) from public.contest_memberships where contest_id='$C' and user_id in ('7a000000-0000-4000-8000-000000000002','7a000000-0000-4000-8000-000000000004','7a000000-0000-4000-8000-000000000005')")" 0
check "members who were there before survive (viewer, appointed scorer)" "$(q -Atc "select count(*) from public.contest_memberships where contest_id='$C' and user_id in ('7a000000-0000-4000-8000-000000000001','7a000000-0000-4000-8000-000000000003') and status='approved'")" 2
check "their scorer scope survives" "$(q -Atc "select count(*) from public.round_scorer_scopes where user_id='7a000000-0000-4000-8000-000000000003' and status='approved'")" 1
check "purge_account is production's after the full rollback" "$(purge)" "$ORIG"
[ "$fail" = 0 ] && echo "REHEARSAL PASS" || { echo "REHEARSAL FAILED"; exit 1; }

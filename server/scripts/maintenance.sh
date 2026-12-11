#!/usr/bin/env bash
# Routine upkeep of the server, by itself, every night (around 05:15, after the nightly backup). Each job is separate: one failing never stops the rest.
#   units       a Pager timer or service that is installed but stopped is started again
#   updates     says so when the web app and API cannot update themselves (someone has changed a file of the code on this computer: auto-update.sh never updates over that)
#   containers  reports a container that is not running (never starts one: you may have stopped it on purpose)
#   backup      makes a backup if the newest is older than 30 hours (needs the backup key, see backup-schedule.sh)
#   bridges     looks every night for newer bridge versions and installs them one at a time (a bridge that does not start is put back), after a backup less than 36 hours old
#   synapse     installs a newer Synapse release after a backup less than 24 hours old, and goes back if it does not become healthy. A patch release (1.164.1 to 1.164.2)
#               goes in at once; a new series (1.164 to 1.165) once its build is 3 days old, so a bad one has been noticed first; a new major (2.x) is always left for you.
#   images      the web server (Caddy) and the database (Postgres, same major version) when their image has a newer build; the database only after a backup less than 24 hours old
#   system      says whether the computer's own security updates are switched on, how many are waiting, and whether it needs a restart (it never restarts by itself)
#   cleanup     old container images and build cache, old journal entries, long log files; warns when the disk is nearly full
# (The Pager web app and API update themselves every 5 minutes: scripts/auto-update.sh.)
# The result of the last run is in data/api/maintenance.json (Admin > Logs warns when a job failed or nothing ran for 3 days); the log is data/maintenance.log.
# Install: ./scripts/maintenance.sh --install    Remove: --remove    Run now: --now    Only look, change nothing: --dry-run    Show the last run: --status
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
ROOT="$PWD"; UNIT_DIR="$HOME/.config/systemd/user"
LOG="$ROOT/data/maintenance.log"; STATUS="$ROOT/data/api/maintenance.json"
SYNAPSE_REPO="docker.io/matrixdotorg/synapse:latest"; DRY="${DRY:-}"

case "${1:-}" in
  --install)
    mkdir -p "$UNIT_DIR" data/api
    cat > "$UNIT_DIR/pager-maintenance.service" <<UNITEOF
[Unit]
Description=Pager nightly maintenance

[Service]
Type=oneshot
WorkingDirectory=$ROOT
ExecStart=$ROOT/scripts/maintenance.sh --now
Nice=10
IOSchedulingClass=idle
TimeoutStartSec=3h
UNITEOF
    cat > "$UNIT_DIR/pager-maintenance.timer" <<UNITEOF
[Unit]
Description=Pager nightly maintenance

[Timer]
OnCalendar=*-*-* 05:15:00
RandomizedDelaySec=10min
Persistent=true

[Install]
WantedBy=timers.target
UNITEOF
    systemctl --user daemon-reload && systemctl --user enable --now pager-maintenance.timer
    loginctl enable-linger "$USER" 2>/dev/null || echo "(Couldn't turn on lingering: maintenance then only runs while you are logged in.)"
    echo "Maintenance is on: every night around 05:15. Log: $LOG"; exit 0;;
  --remove)
    systemctl --user disable --now pager-maintenance.timer 2>/dev/null; rm -f "$UNIT_DIR/pager-maintenance.service" "$UNIT_DIR/pager-maintenance.timer"
    systemctl --user daemon-reload; rm -f "$STATUS"; echo "Nightly maintenance is off."; exit 0;;
  --status|"")
    systemctl --user list-timers pager-maintenance.timer --no-pager 2>/dev/null; tail -n 25 "$LOG" 2>/dev/null || echo "It has not run yet."; exit 0;;
  --now) ;;
  --dry-run) DRY=1;;
  *) echo "Usage: $0 [--install|--remove|--now|--dry-run|--status]" >&2; exit 1;;
esac

mkdir -p data/api
exec 9> data/.maintenance.lock; flock -n 9 || { echo "Maintenance is already running."; exit 0; }
log() { echo "[$(date -Is)] $*" >> "$LOG"; echo "$*"; }

RESULTS=$(mktemp); trap 'rm -f "$RESULTS"' EXIT
run() { # run <name> <function>: the function prints one line (what it did) and returns 0, or 1 when it failed
  local name="$1" note rc
  note="$("$2" 2>&1)"; rc=$?
  note="$(printf '%s' "$note" | tail -n 3 | tr '\n\t' '  ' | cut -c1-300)"
  log "$name: $([ $rc = 0 ] && echo ok || echo FAILED) ${note:+- $note}"
  printf '%s\t%s\t%s\n' "$name" "$rc" "$note" >> "$RESULTS"
}

hours_since_backup() { # hours since the newest backup, or 9999
  local newest; newest=$(ls -1t data/backups/pager-backup-*.tar.enc 2>/dev/null | head -1)
  [ -n "$newest" ] && echo $(( ($(date +%s) - $(stat -c %Y "$newest")) / 3600 )) || echo 9999
}

job_units() {
  local u fixed="" bad=""
  for u in pager-auto-update.timer pager-backup.timer pager-logwatch.service; do
    systemctl --user is-enabled "$u" >/dev/null 2>&1 || continue
    systemctl --user is-active "$u" >/dev/null 2>&1 && continue
    if systemctl --user start "$u" 2>/dev/null; then fixed="$fixed $u"; else bad="$bad $u"; fi
  done
  [ -z "$bad" ] || { echo "could not start:$bad"; return 1; }
  echo "${fixed:+started again:$fixed}${fixed:-all running}"
}

job_updates() {
  # The web app and the API update themselves from GitHub (auto-update.sh). That stops, with only a line in its own log, when a file of the code was changed on this computer:
  # it never updates over changes of its own. Say so here, where Admin > Logs shows it.
  local root dirty target; root=$(cd .. && pwd)
  dirty=$(git -C "$root" status --porcelain --untracked-files=no 2>/dev/null | awk '{print $2}' | head -5 | tr '\n' ' ')
  [ -z "$dirty" ] || { echo "the web app and API are NOT updating: this server has changes of its own in: ${dirty}(undo each with: git checkout -- <file>)"; return 1; }
  target=$(git -C "$root" rev-parse "origin/${PAGER_BRANCH:-master}" 2>/dev/null)
  [ -z "$target" ] || [ "$(cat data/.auto-update-bad 2>/dev/null)" != "$target" ] || { echo "the newest version failed here before, so it is skipped until a newer one arrives"; return 1; }
  echo "up to date: version $(cat "$root/VERSION" 2>/dev/null)"
}

job_containers() {
  # Bridges that stop-unused-bridges.sh stopped (nobody logged in for a week) are stopped on purpose: listed, but not a failure.
  local down="" parked="" svc
  for svc in $(docker compose ps -a --format '{{.Service}} {{.State}}' 2>/dev/null | awk '$2 != "running" {print $1}'); do
    if [ -f "data/bridges/$svc/.unused-since" ]; then parked="$parked$svc "; else down="$down$svc "; fi
  done
  [ -z "$down" ] || { echo "not running: $down${parked:+(stopped as unused: $parked)}"; return 1; }
  echo "all running${parked:+ (stopped as unused: $parked)}"
}

job_backup() {
  [ -f data/backup-public.pem ] || { echo "no backup key, skipped"; return 0; }
  local h; h=$(hours_since_backup)
  [ "$h" -lt 30 ] && { echo "newest is $h hours old"; return 0; }
  systemctl --user is-active pager-backup.service >/dev/null 2>&1 && { echo "the nightly backup is still running"; return 0; }
  ./pager backup --auto >/dev/null 2>&1 || { echo "the backup failed"; return 1; }
  echo "made a backup (the newest was $h hours old)"
}

job_bridges() {
  # Newer versions are looked for every night (when the list is more than 20 hours old), so a fix the bridge project publishes is here the next night.
  if [ ! -f data/versions.available ] || [ -n "$(find data/versions.available -mmin +1200 2>/dev/null)" ]; then ./scripts/update-bridges.sh >/dev/null 2>&1; fi
  local waiting; waiting=$(grep -vx synapse data/versions.available 2>/dev/null | tr '\n' ' ')
  [ -n "${waiting// /}" ] || { echo "nothing waiting"; return 0; }
  [ -z "$DRY" ] || { echo "would install: $waiting"; return 0; }
  local h; h=$(hours_since_backup)
  [ "$h" -le 36 ] || { echo "waiting ($waiting) but the newest backup is $h hours old, so not now"; return 0; }
  local out; out=$(./scripts/update-bridges.sh --apply 2>&1); echo "$out" >> "$LOG"
  local line; line=$(printf '%s\n' "$out" | grep '^== done' | tail -1)
  echo "${line:-no result} (waiting: $waiting)"
  printf '%s' "$line" | grep -q ' 0 put back'
}

synapse_version() { docker run --rm --entrypoint python "$1" -c 'import synapse;print(synapse.__version__)' 2>/dev/null; }
set_env() { # set_env KEY VALUE in .env (empty VALUE removes it)
  grep -v "^$1=" .env > .env.new 2>/dev/null; [ -z "${2:-}" ] || echo "$1=$2" >> .env.new; mv .env.new .env
}
job_synapse() {
  local cur new
  cur=$(docker compose config --format json | python3 -c "import json,sys;print(json.load(sys.stdin)['services']['synapse']['image'])")
  case "$cur" in *@sha256:*) ;; *) echo "not pinned to a version, skipped"; return 0;; esac
  new=$(docker buildx imagetools inspect "$SYNAPSE_REPO" --format '{{.Manifest.Digest}}' 2>/dev/null)
  [ -n "$new" ] || { echo "could not look for a newer version"; return 1; }
  [ "${cur#*@}" != "$new" ] || { echo "current"; return 0; }
  docker pull -q "$SYNAPSE_REPO" >/dev/null 2>&1 || { echo "could not download the newer version"; return 1; }
  local have newv ref="${SYNAPSE_REPO}@${new}"
  have=$(docker compose exec -T synapse python -c 'import synapse;print(synapse.__version__)' 2>/dev/null)
  newv=$(synapse_version "$ref")
  [ -n "$have" ] && [ -n "$newv" ] || { echo "could not read the versions"; return 1; }
  # Same series (a patch): at once. A new series (1.164 to 1.165): once its build is 3 days old. A new major version: never by itself.
  if [ "${have%%.*}" != "${newv%%.*}" ]; then echo "$newv is a new major version ($have now): left for you (read the release notes first)"; return 0; fi
  if [ "${have%.*}" != "${newv%.*}" ]; then
    local built age; built=$(docker image inspect --format '{{.Created}}' "$SYNAPSE_REPO" 2>/dev/null); age=$(( ($(date +%s) - $(date -d "${built:-now}" +%s)) / 3600 ))
    [ "$age" -ge 72 ] || { echo "$newv is a new series but its build is only $age hours old: waiting until it is 3 days old"; return 0; }
  fi
  local h; h=$(hours_since_backup)
  [ "$h" -le 24 ] || { echo "$newv is ready but the newest backup is $h hours old, so not now"; return 0; }
  [ -z "$DRY" ] || { echo "would update $have to $newv"; return 0; }
  set_env SYNAPSE_IMAGE "$ref"
  docker compose up -d --no-deps synapse >/dev/null 2>&1
  local i s
  for i in $(seq 1 36); do s=$(docker inspect --format '{{.State.Health.Status}}' "$(docker compose ps -q synapse)" 2>/dev/null); [ "$s" = healthy ] && break; sleep 5; done
  if [ "$s" = healthy ]; then echo "updated $have to $newv"; return 0; fi
  set_env SYNAPSE_IMAGE "${cur}"
  docker compose up -d --no-deps synapse >/dev/null 2>&1
  echo "$newv did not become healthy: went back to $have"; return 1
}

# Services that run an image by a floating tag (the web server, the database): pulled every night; a service whose image changed is recreated, and put back on the old
# image if it does not come up healthy. The database stays on its major version (postgres:16), which is only changed on purpose.
IMAGE_TAGS=("caddy:2-alpine" "postgres:16-alpine")
job_images() {
  local tag svcs svc ref have plan notes="" bad=0 i ok h
  for tag in "${IMAGE_TAGS[@]}"; do
    ref=$(docker compose config --format json | python3 -c "
import json,sys
t=sys.argv[1]
for k,v in json.load(sys.stdin)['services'].items():
    if v.get('image','').split('@')[0].endswith(t): print(v['image']); break" "$tag")
    svcs=$(docker compose config --format json | python3 -c "
import json,sys
t=sys.argv[1]; print(' '.join(k for k,v in json.load(sys.stdin)['services'].items() if v.get('image','').split('@')[0].endswith(t)))" "$tag")
    [ -n "$ref" ] && [ -n "$svcs" ] || continue
    svc=${svcs%% *}; have=$(docker inspect --format '{{.Image}}' "$(docker compose ps -q "$svc" | head -1)" 2>/dev/null)
    docker pull -q "$ref" >/dev/null 2>&1 || { notes="$notes $tag: could not look;"; bad=1; continue; }
    # Ask Docker Compose itself whether the running container still matches the image the tag points to now. (Comparing the two image ids here by hand always said "different":
    # a container reports its image's config id and a tag its manifest id, so every night said "updated" while nothing was.)
    # shellcheck disable=SC2086
    plan=$(docker compose --dry-run up -d --no-deps $svcs 2>&1)
    case "$plan" in *[Rr]ecreate*) ;; *) notes="$notes $tag current;"; continue;; esac      # (no pipe: with pipefail, grep -q ending early can make a match look like a miss)
    case "$tag" in postgres*) h=$(hours_since_backup); [ "$h" -le 24 ] || { notes="$notes $tag newer but the newest backup is $h hours old, so not now;"; continue; };; esac
    [ -z "$DRY" ] || { notes="$notes $tag would be updated ($svcs);"; continue; }
    # shellcheck disable=SC2086
    docker compose up -d --no-deps $svcs >/dev/null 2>&1
    ok=0
    for i in $(seq 1 36); do
      ok=1
      for svc in $svcs; do
        case "$(docker inspect --format '{{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' "$(docker compose ps -q "$svc" | head -1)" 2>/dev/null)" in "true healthy"|"true -") ;; *) ok=0;; esac
      done
      [ $ok = 1 ] && break; sleep 5
    done
    if [ $ok = 1 ]; then notes="$notes $tag updated;"
    else docker tag "$have" "$ref" 2>/dev/null; docker compose up -d --no-deps $svcs >/dev/null 2>&1; notes="$notes $tag did not come up healthy: put back;"; bad=1; fi
  done
  echo "${notes:-nothing to do}"; return $bad
}

job_system() {
  # Switched on means the updater is told to run (APT::Periodic::Unattended-Upgrade is 1 or more): the service being enabled is not enough, it stays idle when that is 0.
  local on sec reboot=""; on=$(apt-config dump 2>/dev/null | sed -n 's/^APT::Periodic::Unattended-Upgrade "\([0-9]*\)";/\1/p' | head -1)
  sec=$(apt list --upgradable 2>/dev/null | grep -ci security)
  [ -f /var/run/reboot-required ] && reboot="; the computer needs a restart (a kernel or core library update): restart it when it suits you"
  if [ "${on:-0}" -ge 1 ]; then echo "automatic security updates: on; $sec waiting$reboot"
  else echo "automatic security updates are OFF (APT::Periodic::Unattended-Upgrade is 0), $sec waiting: turn on with scripts/system-updates.sh$reboot"; return 1; fi
}

job_cleanup() {
  docker image prune -f >/dev/null 2>&1
  docker builder prune -f --filter until=168h >/dev/null 2>&1
  journalctl --user --vacuum-time=30d >/dev/null 2>&1
  local f; for f in data/*.log; do [ -f "$f" ] && [ "$(wc -l < "$f")" -gt 2000 ] && { tail -n 1000 "$f" > "$f.tmp" && mv "$f.tmp" "$f"; }; done
  local pct; pct=$(df --output=pcent / | tail -1 | tr -dc '0-9')
  [ "$pct" -lt 90 ] || { echo "the disk is $pct% full"; return 1; }
  echo "disk $pct% full"
}

[ -z "$DRY" ] || log "(dry run: nothing is changed)"
log "== maintenance started"
run units job_units
run updates job_updates
run containers job_containers
run backup job_backup
run bridges job_bridges
run synapse job_synapse
run images job_images
run system job_system
run cleanup job_cleanup

[ -n "$DRY" ] && { log "== dry run done"; exit 0; }
python3 - "$RESULTS" "$STATUS" <<'PY'
import json, sys, datetime
tasks = []
for line in open(sys.argv[1], encoding="utf-8"):
    name, rc, note = (line.rstrip("\n").split("\t") + ["", "", ""])[:3]
    tasks.append({"name": name, "ok": rc == "0", "note": note})
doc = {"at": datetime.datetime.now(datetime.timezone.utc).isoformat(), "ok": all(t["ok"] for t in tasks), "tasks": tasks}
json.dump(doc, open(sys.argv[2] + ".tmp", "w")); import os; os.replace(sys.argv[2] + ".tmp", sys.argv[2])
PY
log "== maintenance done"

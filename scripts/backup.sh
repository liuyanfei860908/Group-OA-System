#!/usr/bin/env bash
set -euo pipefail

source "$(dirname -- "$0")/snapshot-common.sh"
[[ $# -le 1 ]] || fail '用法: scripts/backup.sh [备份目录]'
backup_dir=${1:-"$project_dir/backups"}
mkdir -p -- "$backup_dir"
backup_dir=$(cd -- "$backup_dir" && pwd -P)
cd -- "$project_dir"
mkdir -- "$lock_dir" || fail '已有备份或恢复任务。'

workspace=''
resume=0
cleanup() {
  local status=$?
  trap - EXIT
  if [[ -n $workspace ]]; then rm -rf -- "$workspace"; fi
  if [[ $resume -eq 1 ]] && ! docker compose up -d --wait app; then
    printf '%s\n' '应用恢复启动失败，请检查 docker compose logs app。' >&2
    status=1
  fi
  rmdir -- "$lock_dir"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

stamp=$(date -u '+%Y%m%dT%H%M%SZ')
workspace=$(mktemp -d "$backup_dir/.backup-$stamp-XXXXXX")
running_services=$(docker compose ps --services --status running)
if grep -Fxq app <<< "$running_services"; then
  resume=1
  docker compose stop app
fi

docker compose exec -T db pg_dump --username=postgres --dbname=moumou --format=custom \
  --no-owner --no-privileges > "$workspace/database.dump"
attachment_volume 'tar -C attachments -czf - .' > "$workspace/attachments.tar.gz"
(cd -- "$workspace" && checksums > SHA256SUMS)

snapshot="$backup_dir/${workspace##*/.}"
mv -- "$workspace" "$snapshot"
workspace=''
printf '%s\n' "$snapshot"

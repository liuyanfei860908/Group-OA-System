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

[[ $key_root == /* ]] || fail '密钥目录必须是绝对路径'
mkdir -p -m 700 -- "$key_root"
key_root=$(cd "$key_root" && pwd -P)
[[ $key_root/ != "$backup_dir/"* && $backup_dir/ != "$key_root/"* ]] || fail '密钥目录与备份目录必须分离'
key_dir=$(mktemp -d "$key_root/oa-XXXXXXXXXXXX")
node "$crypto" init "$key_dir"
printf '%s\n' "${key_dir##*/}" > "$workspace/key-id"
attachment_volume "if test -e attachments/$vault; then test -f attachments/$vault && test ! -L attachments/$vault && cat attachments/$vault || exit 1; fi" > "$key_dir/master"
master_size=$(wc -c < "$key_dir/master" | tr -d ' ')
[[ $master_size == 0 || $master_size == 32 ]] || fail '应用主密钥长度异常'
digest=$(master_digest "$key_dir/master")
docker compose exec -T db pg_dump --username=postgres --dbname=moumou --format=custom \
  --no-owner --no-privileges | node "$crypto" seal "$key_dir" "db-$digest" > "$workspace/database.dump.enc"
attachment_volume "tar -C attachments --exclude=./$vault -czf - ." |
  node "$crypto" seal "$key_dir" "files-$digest" > "$workspace/attachments.tar.gz.enc"
node "$crypto" open "$key_dir" "db-$digest" "$workspace/database.dump.enc" |
  cat > /dev/null
node "$crypto" open "$key_dir" "files-$digest" "$workspace/attachments.tar.gz.enc" |
  validate_archive 0 || fail '附件归档包含无效路径或文件类型。'
(cd -- "$workspace" && checksums > SHA256SUMS)

snapshot="$backup_dir/${workspace##*/.}"
mv -- "$workspace" "$snapshot"
workspace=''
printf '%s\n' "$snapshot"

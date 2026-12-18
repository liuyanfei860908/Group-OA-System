#!/usr/bin/env bash
set -euo pipefail

source "$(dirname -- "$0")/snapshot-common.sh"
replace=0
if [[ ${1:-} == '--replace' ]]; then
  replace=1
  shift
fi
[[ $# -eq 1 ]] || fail '用法: scripts/restore.sh [--replace] 备份目录'
snapshot=$(cd -- "$1" && pwd -P)
(cd -- "$snapshot" && checksums | cmp -s - SHA256SUMS) || fail '备份校验和验证失败。'
cd -- "$project_dir"
mkdir -- "$lock_dir" || fail '已有备份或恢复任务。'
trap 'rmdir -- "$lock_dir"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

resume=0
running_services=$(docker compose ps --services --status running)
if grep -Fxq app <<< "$running_services"; then
  [[ $replace -eq 1 ]] || fail '当前应用仍在运行。请使用空实例恢复，或明确提供 --replace。'
  resume=1
fi

docker compose up -d --wait db
docker compose exec -T db pg_restore --list < "$snapshot/database.dump" > /dev/null
attachment_volume 'tar -tvzf -' < "$snapshot/attachments.tar.gz" | awk '
  function uuid(s) {
    return length(s) == 36 && s ~ /^[a-f0-9]+-[a-f0-9]+-[a-f0-9]+-[a-f0-9]+-[a-f0-9]+$/ &&
      substr(s,9,1) == "-" && substr(s,14,1) == "-" && substr(s,19,1) == "-" && substr(s,24,1) == "-"
  }
  NF != 6 { invalid = 1; next }
  $1 ~ /^d/ && $6 == "./" { root = 1; next }
  $1 ~ /^d/ && $6 == "./android-releases/" { next }
  $1 ~ /^-/ && substr($6,1,2) == "./" && uuid(substr($6,3)) { next }
  $1 ~ /^-/ && $6 ~ /^\.\/android-releases\/.*\.apk$/ && uuid(substr($6,20,length($6)-23)) { next }
  { invalid = 1 }
  END { if (!root || invalid) exit 1 }
' || fail '附件归档包含无效路径或文件类型。'
attachment_volume 'test ! -e .restore-stage && test ! -e .restore-previous' || fail '存在未完成的恢复，请先检查附件卷。'

if [[ $replace -eq 0 ]]; then
  has_data=$(docker compose exec -T db psql -XAt -U moumou -d moumou \
    -c "SELECT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public');")
  [[ $has_data == f ]] || fail '目标数据库已初始化。请使用空实例恢复，或明确提供 --replace。'
  attachment_volume 'test -z "$(ls -A attachments)"' || fail '目标附件卷有文件。请使用空实例恢复，或明确提供 --replace。'
fi

docker compose stop app
attachment_volume '
  mkdir -m 700 .restore-stage
  stage_cleanup() {
    if [ -d .restore-previous ] && [ ! -d attachments ]; then mv .restore-previous attachments; fi
    if [ -d .restore-stage ]; then rm -rf .restore-stage; fi
  }
  trap stage_cleanup EXIT
  tar -xzf - --no-same-owner --no-same-permissions -C .restore-stage
  mv attachments .restore-previous
  mv .restore-stage attachments
' < "$snapshot/attachments.tar.gz"

if ! {
  printf 'BEGIN;\nDROP SCHEMA IF EXISTS public CASCADE;\nCREATE SCHEMA public AUTHORIZATION moumou;\n'
  docker compose exec -T db pg_restore --no-owner --no-privileges --file=- < "$snapshot/database.dump" &&
    cat <<'SQL'
DELETE FROM public.sessions;
DELETE FROM public.login_throttles;
DO $$
BEGIN
  IF to_regclass('public.backup_schedule') IS NOT NULL THEN
    UPDATE public.backup_schedule SET enabled=false,next_run_at=NULL,heartbeat_at=NULL,lease_until=NULL,
      last_result=CASE WHEN last_result='running' THEN 'interrupted' ELSE last_result END,
      last_message=CASE WHEN last_result='running' THEN '已从备份恢复，请重新确认调度设置。' ELSE last_message END;
  END IF;
END $$;
COMMIT;
SQL
} | docker compose exec -T db psql -Xq -v ON_ERROR_STOP=1 -U moumou -d moumou; then
  attachment_volume 'mv attachments .restore-stage; mv .restore-previous attachments; rm -rf .restore-stage' ||
    fail '数据库恢复失败，且附件回退未完成。应用已停止，请检查附件卷。'
  fail '数据库恢复失败，附件已回退，应用保持停止。'
fi

attachment_volume 'rm -rf .restore-previous'
if [[ $resume -eq 1 ]]; then docker compose up -d --wait app; fi
printf '%s\n' '已恢复数据库与附件。原会话已失效，请重新登录。'

#!/usr/bin/env bash

umask 077

project_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
lock_dir="$project_dir/.maintenance.lock"

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

checksums() {
  local files="database.dump attachments.tar.gz"
  if [[ -f key-id ]]; then files="key-id database.dump.enc attachments.tar.gz.enc"; fi
  if command -v sha256sum >/dev/null; then
    sha256sum $files
  else
    shasum -a 256 $files
  fi
}

attachment_volume() {
  docker compose run --rm --no-deps -T --entrypoint sh app -ec "cd /var/lib/moumou; $1"
}

vault=9f12b347-baf1-4ee6-b8f4-2fd22694c4bd
key_root=${OA_BACKUP_KEY_DIR:-"$HOME/.config/oa-backup-keys"}
crypto="$project_dir/scripts/snapshot-crypto.mjs"

validate_archive() {
  attachment_volume 'tar --absolute-names --numeric-owner --quoting-style=escape -tvzf -' | awk -v vault="./$vault" -v legacy="$1" '
    function uuid(s) {
      return length(s)==36 && s ~ /^[a-f0-9]+-[a-f0-9]+-[a-f0-9]+-[a-f0-9]+-[a-f0-9]+$/ &&
        substr(s,9,1)=="-" && substr(s,14,1)=="-" && substr(s,19,1)=="-" && substr(s,24,1)=="-"
    }
    NF!=6 || seen[$6]++ {invalid=1; next}
    $1 ~ /^d/ && $6=="./" {root=1; next}
    $1 ~ /^d/ && ($6=="./android-releases/" || $6=="./tenders/") {next}
    $1 !~ /^-/ {invalid=1; next}
    $6==vault && !legacy {invalid=1; next}
    substr($6,1,2)=="./" && uuid(substr($6,3)) {next}
    $6 ~ /^\.\/android-releases\/[^/]+\.apk$/ && uuid(substr($6,20,length($6)-23)) {next}
    $6 ~ /^\.\/tenders\/[^/]+\.(docx|pdf)$/ && uuid(substr($6,11,36)) && substr($6,47) ~ /^\.(docx|pdf)$/ {next}
    {invalid=1}
    END {if (!root || invalid) exit 1}
  '
}

master_digest() {
  node -e "console.log(require('crypto').createHash('sha256').update(require('fs').readFileSync(process.argv[1])).digest('hex'))" "$1"
}

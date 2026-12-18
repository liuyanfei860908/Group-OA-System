#!/usr/bin/env bash

umask 077

project_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
lock_dir="$project_dir/.maintenance.lock"

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

checksums() {
  if command -v sha256sum >/dev/null; then
    sha256sum database.dump attachments.tar.gz
  else
    shasum -a 256 database.dump attachments.tar.gz
  fi
}

attachment_volume() {
  docker compose run --rm --no-deps -T --entrypoint sh app -ec "cd /var/lib/moumou; $1"
}

#!/usr/bin/env bash
# Installs a fresh Moodle at http://lms.test (port 80).
#   MOODLE_SCORM_STANDARD=1  SCORM 1.2 standard mode: 4,096-character suspend_data, 255-character fields
set -euo pipefail
cd "$(dirname "$0")"

MOODLE_TAG=v5.3.2
MOODLE_COMMIT=07e0b772dd712500fb508b6c0515da33f323b1f6
COMPOSER_IMAGE=composer:2.11.4@sha256:e9b7acaf51666397cca0df2e570b7e1bf01a3bb8154737244025b6e215baaa0e
source_dir=../.work/moodle

mkdir -p ../.work/packages
docker compose down --volumes 2>/dev/null
docker compose pull --quiet &
if [ ! -d "$source_dir/.git" ]; then
  git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$MOODLE_TAG" https://github.com/moodle/moodle.git "$source_dir"
fi
test "$(git -C "$source_dir" rev-parse HEAD)" = "$MOODLE_COMMIT"
docker run --rm --user "$(id -u):$(id -g)" --volume "$PWD/$source_dir:/app" "$COMPOSER_IMAGE" \
  install --no-dev --no-interaction --no-progress --quiet --classmap-authoritative --ignore-platform-reqs
wait

docker compose up --detach --wait
php() { docker compose exec -T --user www-data lms php "$@"; }
php admin/cli/install_database.php --agree-license --adminpass=Admin-1234 --adminemail=admin@example.com \
  --fullname='LMS tests' --shortname=lmstests
php admin/cli/cfg.php --component=scorm --name=scormstandard --set="${MOODLE_SCORM_STANDARD:-0}"
php /harness/seed.php
curl --fail --silent --show-error --output /dev/null --retry 10 --retry-all-errors \
  --resolve lms.test:80:127.0.0.1 http://lms.test/login/index.php

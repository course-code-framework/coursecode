#!/usr/bin/env bash
# Installs a fresh ILIAS at http://lms.test (port 80). The image sets itself up when it starts.
set -euo pipefail
cd "$(dirname "$0")"

mkdir -p ../.work/packages
docker compose down --volumes 2>/dev/null
docker compose pull --quiet
docker compose up --detach --wait || { docker compose logs --tail 200 lms; exit 1; }
curl --fail --silent --show-error --output /dev/null --retry 10 --retry-all-errors \
  --resolve lms.test:80:127.0.0.1 http://lms.test/login.php

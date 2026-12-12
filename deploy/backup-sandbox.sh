#!/bin/sh
# Run from the sandbox compose directory, before updating the app.
set -eu
umask 077
db() {
  docker compose --env-file .env.sandbox -p takolako-dev -f docker-compose.sandbox.yml exec -T postgres-dev "$@"
}
test "$(db psql -U tk_delivery_dev -d tk_delivery_dev -Atc 'SELECT current_database()')" = tk_delivery_dev
mkdir -p ../backups/pre-deploy
file="../backups/pre-deploy/tk_delivery_dev-$(date -u +%Y%m%d-%H%M%S).dump"
trap 'rm -f "$file.tmp"' EXIT
db pg_dump -U tk_delivery_dev -d tk_delivery_dev -Fc > "$file.tmp"
test -s "$file.tmp"
db pg_restore --file=/dev/null < "$file.tmp"
mv "$file.tmp" "$file"
echo "Verified sandbox dump $(basename "$file")"

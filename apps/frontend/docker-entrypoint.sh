#!/bin/sh
set -eu

case "${AUTH_DIAGNOSTICS_ENABLED:-true}" in
  false) auth_diagnostics_enabled=false ;;
  *) auth_diagnostics_enabled=true ;;
esac

template=/etc/nginx/index.html.template
index=/usr/share/nginx/html/index.html
temporary_index=/tmp/budget-index.html

if ! grep -Eq 'authDiagnosticsEnabled: (true|false)' "$template"; then
  exit 1
fi

sed -E "s/authDiagnosticsEnabled: (true|false)/authDiagnosticsEnabled: ${auth_diagnostics_enabled}/" \
  "$template" > "$temporary_index"
cat "$temporary_index" > "$index"
rm "$temporary_index"

exec nginx -c /etc/nginx/nginx.conf "$@"

#!/usr/bin/env bash
# Regenera tests/helpers/schema.json corriendo TODAS las migraciones
# en un Postgres de verdad.
#
# Hay que correrlo cuando una migracion agrega o quita columnas: si
# no, el guardia del fake rechaza una columna nueva que si existe.
#
#   bash tests/helpers/schema-snapshot.sh [puerto]
set -euo pipefail
PUERTO="${1:-55432}"
DB="esquema_snapshot_$$"
AQUI="$(cd "$(dirname "$0")/../.." && pwd)"

psql -h 127.0.0.1 -p "$PUERTO" -U qa -d postgres -q -c "CREATE DATABASE $DB;"
trap 'psql -h 127.0.0.1 -p "$PUERTO" -U qa -d postgres -q -c "DROP DATABASE IF EXISTS $DB;" >/dev/null 2>&1' EXIT

for f in $(ls "$AQUI"/supabase/migrations/*.sql | sort); do
  psql -h 127.0.0.1 -p "$PUERTO" -U qa -d "$DB" -v ON_ERROR_STOP=1 -q -f "$f"
done

psql -h 127.0.0.1 -p "$PUERTO" -U qa -d "$DB" -tA -c "
SELECT json_object_agg(table_name, cols)::text FROM (
  SELECT table_name, json_agg(column_name ORDER BY ordinal_position) AS cols
  FROM information_schema.columns WHERE table_schema='public'
  GROUP BY table_name) t;" \
  | node -e "
    let s=''; process.stdin.on('data',d=>s+=d).on('end',()=>{
      require('fs').writeFileSync('$AQUI/tests/helpers/schema.json',
        JSON.stringify(JSON.parse(s), null, 1) + '\n');
      const o=JSON.parse(s);
      console.log('  esquema: ' + Object.keys(o).length + ' tablas, '
        + Object.values(o).reduce((a,c)=>a+c.length,0) + ' columnas');
    });"

#!/bin/sh
set -eu

cd "$(dirname "$0")"

app_url=$(node --env-file=.env.local --input-type=module -e '
    import { getServerConfig } from "./backend/config.js";
    console.log(getServerConfig().appUrl);
')

pg_isready="$(brew --prefix postgresql@16)/bin/pg_isready"
if ! "$pg_isready" -q -h 127.0.0.1 -p 5432; then
    brew services run postgresql@16
    for attempt in 1 2 3 4 5 6 7 8 9 10; do
        if "$pg_isready" -q -h 127.0.0.1 -p 5432; then
            break
        fi
        sleep 1
    done
    "$pg_isready" -h 127.0.0.1 -p 5432
fi

case "$(curl --silent --max-time 3 "$app_url/api/health")" in
    '{"status":"ready"}')
        printf 'A PPI já está rodando em %s\n' "$app_url"
        exit 0
        ;;
    '{"status":"unavailable"}')
        printf '%s\n' 'O servidor da PPI está aberto, mas o banco está indisponível ou o schema está incompleto.' >&2
        exit 1
        ;;
esac

exec npm run dev:local

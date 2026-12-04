#!/bin/bash
set -e

cd "$(dirname "$0")"
backend=(.venv/bin/python -m uvicorn src.api:app --ws websockets-sansio --reload --reload-dir src)
if [[ -f .env.pass ]] && command -v pass-cli >/dev/null; then
    pass-cli run --env-file .env.pass -- "${backend[@]}" &
else
    "${backend[@]}" &
fi
backend_pid=$!
npm run dev --prefix frontend &
frontend_pid=$!
trap 'kill "$backend_pid" "$frontend_pid" 2>/dev/null || true' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
wait -n "$backend_pid" "$frontend_pid"

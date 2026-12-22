#!/usr/bin/env bash
# Linux CI, after the CLI and stock UI build. Each background task has its own environment.
set -euo pipefail
work=$(mktemp -d "${RUNNER_TEMP:?}/hh-checks-XXXXXX")
trap 'rm -rf -- "$work"' EXIT

# The stock walk and verify:actions manage their own panels. The other two use these
# accounts and ports. "up" waits for the spawned panel's run record before returning.
run_check() {
  local check=$1
  export HHOSTED_HOME="$work/$check"
  mkdir "$HHOSTED_HOME"
  case "$check" in
    stock)
      HHOSTED_SMOKE_PORT=6979 pnpm run smoke
      ;;
    noc-console)
      node scripts/build-uis.mjs noc-console --zip
      export HHOSTED_SMOKE_USER=smoke HHOSTED_SMOKE_SECRET=smoke-secret-12
      HHOSTED_SECRET="$HHOSTED_SMOKE_SECRET" node dist/cli.js account create smoke --scope read,lifecycle,config,proxy,admin
      node dist/cli.js ui-switch --file uis/dist/home-hosted-ui-noc-console.zip
      trap 'node dist/cli.js down' EXIT
      node dist/cli.js up --port 6980
      HHOSTED_SMOKE_URL=http://127.0.0.1:6980 pnpm run smoke
      ;;
    actions)
      VERIFY_PORT=6994 pnpm run verify:actions
      ;;
    auth)
      export AUDIT_PORT=6982 AUDIT_SECRET=audit-secret-123456
      HHOSTED_SECRET="$AUDIT_SECRET" node dist/cli.js account create audit --scope read,lifecycle,config,proxy,admin
      trap 'node dist/cli.js down' EXIT
      node dist/cli.js up --port "$AUDIT_PORT"
      pnpm run audit:auth
      ;;
  esac
}

checks=(stock noc-console actions auth)
declare -A pids
for check in "${checks[@]}"; do
  run_check "$check" >"$work/$check.log" 2>&1 &
  pids[$check]=$!
done

# Wait for every task, keeping its output together and propagating any failure.
status=0
for check in "${checks[@]}"; do
  if ! wait "${pids[$check]}"; then
    echo "::error::Smoke check failed ($check)"
    status=1
  fi
  echo "::group::$check"
  cat "$work/$check.log"
  echo "::endgroup::"
done
exit "$status"

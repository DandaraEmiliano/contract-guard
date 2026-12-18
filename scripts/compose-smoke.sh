#!/usr/bin/env bash
# Smoke test of the full Docker Compose stack (db + setup + api + web).
# Usage: ./scripts/compose-smoke.sh            (leaves the stack running)
#        KEEP_STACK=0 ./scripts/compose-smoke.sh (tears it down at the end)
set -euo pipefail

API=http://localhost:3001
WEB=http://localhost:3000
PASSWORD=${SEED_USER_PASSWORD:-ContractGuard@2026}
fail() { echo "FAIL: $*" >&2; docker compose logs --no-color --tail=80 >&2 || true; exit 1; }
check() { echo "ok - $*"; }

docker compose up -d --build

echo "waiting for api health..."
for _ in $(seq 1 60); do curl -fsS "$API/health" >/dev/null 2>&1 && break; sleep 3; done
curl -fsS "$API/health" | grep -q '"database":"up"' || fail "api /health"
check "api healthy (database up)"

[ "$(docker compose ps -a --format '{{.Service}} {{.ExitCode}}' | awk '$1=="setup"{print $2}')" = "0" ] || fail "setup did not exit 0"
check "setup (migrations, seed, pipeline) exited 0"

login() { curl -fsS -X POST "$API/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$1\",\"password\":\"$PASSWORD\"}" | sed -E 's/.*"accessToken":"([^"]+)".*/\1/'; }
SUL=$(login ana.auditora@sul.local) || fail "login SUL"
SUDESTE=$(login bruno.auditor@sudeste.local) || fail "login SUDESTE"
check "login with demo users"

CONTRACTS=$(curl -fsS "$API/contracts" -H "Authorization: Bearer $SUL")
echo "$CONTRACTS" | grep -q 'CT-1001' || fail "SUL should see CT-1001"
echo "$CONTRACTS" | grep -q 'CT-2002' && fail "SUL must not see CT-2002"
check "Regional isolation on /contracts"

ID_1001=$(echo "$CONTRACTS" | sed -E 's/.*"id":"([^"]+)","sourceCode":"CT-1001".*/\1/')
ID_2002=$(curl -fsS "$API/contracts" -H "Authorization: Bearer $SUDESTE" | sed -E 's/.*"id":"([^"]+)","sourceCode":"CT-2002".*/\1/')
[ "$(curl -s -o /dev/null -w '%{http_code}' "$API/contracts/$ID_2002" -H "Authorization: Bearer $SUL")" = "404" ] || fail "cross-Regional access must be 404"
check "cross-Regional contract access returns 404"

curl -fsS "$API/contracts/$ID_1001" -H "Authorization: Bearer $SUL" | grep -q '"consumed":"44000.00"' || fail "CT-1001 ledger consumed"
check "CT-1001 ledger consumed = 44000.00"

FINDINGS=$(curl -fsS "$API/findings?contractId=$ID_1001" -H "Authorization: Bearer $SUL")
for rule in RETROACTIVE_ADJUSTMENT_PENDING SLA_DEFLATOR_NOT_APPLIED BILLED_QUANTITY_EXCEEDS_MEASURED; do
  echo "$FINDINGS" | grep -q "$rule" || fail "missing finding $rule"
done
check "CT-1001 deterministic findings present"

curl -fsS "$API/contracts/$ID_1001/extractions" -H "Authorization: Bearer $SUL" | grep -q 'PENDING_REVIEW' || fail "mock extraction should be pending review"
check "AI (mock) extractions pending human review"

START=$(date +%s)
SSE=$(curl -fsS -N --max-time 30 -X POST "$API/contracts/$ID_1001/ask" -H "Authorization: Bearer $SUL" -H 'Content-Type: application/json' -d '{"question":"Qual o saldo consumido?"}')
ELAPSED=$(( $(date +%s) - START ))
echo "$SSE" | grep -q '^event: done' || fail "SSE stream did not finish"
[ "$ELAPSED" -ge 4 ] || fail "mock latency should be ~5-6s, got ${ELAPSED}s"
check "Q&A streamed over SSE in ${ELAPSED}s"

[ "$(curl -s -o /dev/null -w '%{http_code}' "$WEB/login")" = "200" ] || fail "web /login"
[ "$(curl -s -o /dev/null -w '%{http_code}' "$WEB/")" = "307" ] || fail "web / should redirect to login without session"
check "web cockpit up (login page, protected routes redirect)"

[ "$(curl -s -o /dev/null -w '%{http_code}' "$API/docs")" = "200" ] || fail "swagger"
check "Swagger available at /docs"

if [ "${KEEP_STACK:-1}" = "0" ]; then docker compose down -v; fi
echo "compose smoke test passed"

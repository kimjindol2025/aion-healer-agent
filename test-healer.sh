#!/bin/bash

# ═════════════════════════════════════════════════════════════════════════════
# AION Healer Agent - Integration Tests
# ═════════════════════════════════════════════════════════════════════════════

set -e

URL="http://localhost:5060"
PASSED=0
FAILED=0
TOTAL=0

test_case() {
  local name=$1
  local expected=$2
  local actual=$3

  TOTAL=$((TOTAL + 1))
  echo ""
  echo "[TEST $TOTAL] $name"

  if echo "$actual" | grep -q "$expected"; then
    echo "✅ PASS"
    PASSED=$((PASSED + 1))
  else
    echo "❌ FAIL"
    echo "Expected: $expected"
    echo "Got: $actual"
    FAILED=$((FAILED + 1))
  fi
}

# ─── 테스트 시작 ──────────────────────────────────────────────────────────────

echo ""
echo "═══════════════════════════════════════════════════════════════════════"
echo "AION Healer Agent - Integration Tests"
echo "═══════════════════════════════════════════════════════════════════════"
echo ""

cd ~/aion-guardians/healer-agent

# 기존 서버 정리
pkill -f "node healer-agent.js" 2>/dev/null || true
sleep 1

# npm install
if [ ! -d "node_modules" ]; then
  echo "Installing dependencies..."
  npm install > /dev/null 2>&1
fi

# 서버 시작
echo "Starting Healer Agent..."
node healer-agent.js > /dev/null 2>&1 &
SERVER_PID=$!
sleep 2

if ! ps -p $SERVER_PID > /dev/null; then
  echo "❌ Failed to start Healer Agent"
  exit 1
fi

echo "✓ Healer Agent started (PID: $SERVER_PID)"
echo ""

# ─── 테스트 케이스 ────────────────────────────────────────────────────────────

echo "Running tests..."
echo ""

# 테스트 1: Health Check
RESPONSE=$(curl -s $URL/health)
test_case "1. Health Check" "ok" "$RESPONSE"

# 테스트 2: Get Monitored Services (초기)
RESPONSE=$(curl -s $URL/api/watch)
test_case "2. Get Services (initial)" "orchestrator" "$RESPONSE"

# 테스트 3: Register New Service
RESPONSE=$(curl -s -X POST $URL/api/watch \
  -H "Content-Type: application/json" \
  -d '{"name":"test-service","url":"http://localhost:9999/health","restart_cmd":"true &"}')
test_case "3. Register Service" "test-service" "$RESPONSE"

# 테스트 4: Get Services (업데이트 후)
RESPONSE=$(curl -s $URL/api/watch)
test_case "4. Get Services (after register)" "test-service" "$RESPONSE"

# 테스트 5: Manual Heal
RESPONSE=$(curl -s -X POST $URL/api/heal/test-service)
test_case "5. Manual Heal" "result" "$RESPONSE"

# 테스트 6: Heal History
RESPONSE=$(curl -s $URL/api/history)
test_case "6. Heal History" "history" "$RESPONSE"

# ─── 결과 요약 ────────────────────────────────────────────────────────────────

echo ""
echo "═══════════════════════════════════════════════════════════════════════"
echo "Test Results: $PASSED/$TOTAL passed"
echo "═══════════════════════════════════════════════════════════════════════"
echo ""

# 서버 정리
kill $SERVER_PID 2>/dev/null || true
sleep 1

if [ $FAILED -eq 0 ]; then
  echo "✅ All tests passed!"
  exit 0
else
  echo "❌ $FAILED test(s) failed"
  exit 1
fi

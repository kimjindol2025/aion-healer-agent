#!/usr/bin/env node

/**
 * ═════════════════════════════════════════════════════════════════════════════
 * AION Phase 3 - Healer Agent (Guardian)
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * 역할: 등록된 서비스들을 모니터링하고, 다운된 서비스를 자동 복구
 * 포트: 5060
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// ─── 설정 ─────────────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 5060;
const SERVICES_FILE = path.join(__dirname, 'services.json');
const ORCHESTRATOR_URL = 'http://localhost:5050';

// ─── 상태 저장소 ──────────────────────────────────────────────────────────────

const healerState = {
  services: [],
  history: [],
  startTime: Date.now(),

  loadServices() {
    try {
      const data = fs.readFileSync(SERVICES_FILE, 'utf8');
      this.services = JSON.parse(data);
    } catch (err) {
      console.error('[Healer] Error loading services:', err.message);
      this.services = [];
    }
  },

  saveServices() {
    try {
      fs.writeFileSync(SERVICES_FILE, JSON.stringify(this.services, null, 2));
    } catch (err) {
      console.error('[Healer] Error saving services:', err.message);
    }
  },

  addHistory(entry) {
    this.history.push({
      ...entry,
      timestamp: Date.now()
    });
    // 최대 1000개까지만 유지
    if (this.history.length > 1000) {
      this.history.shift();
    }
  }
};

// ─── 헬스체크 로직 ────────────────────────────────────────────────────────────

/**
 * 서비스 헬스체크
 */
async function checkServiceHealth(service) {
  try {
    const response = await fetch(service.url, {
      timeout: 5000,
      method: 'GET'
    });

    return {
      healthy: response.status === 200,
      status: response.status,
      error: null
    };
  } catch (err) {
    return {
      healthy: false,
      status: 0,
      error: err.message
    };
  }
}

/**
 * 서비스 재시작
 */
function healService(service) {
  try {
    console.log(`[Healer] 🔧 Healing service: ${service.name}`);
    execSync(`${service.restart_cmd}`, {
      stdio: 'pipe',
      timeout: 10000
    });

    // 서비스가 시작될 때까지 잠깐 대기
    setTimeout(() => {
      console.log(`[Healer] ✅ Service healed: ${service.name}`);
    }, 2000);

    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Orchestrator에 이벤트 기록
 */
async function recordHealEvent(serviceName, result) {
  try {
    const event = {
      type: 'service.healed',
      source: 'healer-agent',
      payload: {
        service: serviceName,
        success: result.success,
        error: result.error || null,
        timestamp: Date.now()
      }
    };

    const response = await fetch(`${ORCHESTRATOR_URL}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
      timeout: 5000
    });

    if (response.ok) {
      console.log(`[Healer] 📝 Event recorded for ${serviceName}`);
    }
  } catch (err) {
    console.error(`[Healer] Failed to record event: ${err.message}`);
  }
}

// ─── 모니터링 루프 ────────────────────────────────────────────────────────────

let monitorLoopActive = false;

async function startMonitorLoop() {
  if (monitorLoopActive) return;
  monitorLoopActive = true;

  console.log('[Healer] 🔍 Monitor loop started');

  const loop = async () => {
    for (const service of healerState.services) {
      const health = await checkServiceHealth(service);

      if (health.healthy) {
        // ✅ 서비스 정상
        if (service.fail_count > 0) {
          console.log(`[Healer] ✅ Service recovered: ${service.name}`);
          healerState.addHistory({
            service: service.name,
            action: 'recovered',
            fail_count: service.fail_count
          });
          service.fail_count = 0;
        }
        service.status = 'up';
      } else {
        // ❌ 서비스 다운
        service.fail_count++;
        console.log(
          `[Healer] ❌ Health check failed for ${service.name} ` +
          `(${service.fail_count}/${service.max_retries})`
        );

        // 재시도 횟수 초과 → 치료 시작
        if (service.fail_count >= service.max_retries) {
          console.log(`[Healer] 🏥 Attempting to heal: ${service.name}`);
          service.status = 'healing';

          const result = healService(service);
          healerState.addHistory({
            service: service.name,
            action: 'healed',
            success: result.success,
            error: result.error
          });

          if (result.success) {
            service.healed_count++;
            service.fail_count = 0;
            service.status = 'up';
            await recordHealEvent(service.name, result);
          } else {
            service.status = 'failed';
            await recordHealEvent(service.name, result);
          }
        }
      }

      service.last_check = Date.now();
    }

    healerState.saveServices();
  };

  // 10초 간격 모니터링
  await loop();
  setInterval(loop, 10000);
}

// ─── Express 앱 ───────────────────────────────────────────────────────────────

const app = express();

app.use(express.json());
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next();
});

// GET /health
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    port: PORT,
    service: 'AION Healer Agent',
    uptime: Date.now() - healerState.startTime,
    monitored_services: healerState.services.length,
    total_heals: healerState.services.reduce((sum, s) => sum + s.healed_count, 0)
  });
});

// GET /api/watch
app.get('/api/watch', (req, res) => {
  res.json({
    services: healerState.services.map(s => ({
      name: s.name,
      status: s.status,
      url: s.url,
      fail_count: s.fail_count,
      max_retries: s.max_retries,
      healed_count: s.healed_count,
      last_check: s.last_check
    }))
  });
});

// POST /api/watch
app.post('/api/watch', (req, res) => {
  const { name, url, restart_cmd } = req.body;

  if (!name || !url || !restart_cmd) {
    return res.status(400).json({
      error: 'Missing required fields: name, url, restart_cmd'
    });
  }

  const existing = healerState.services.find(s => s.name === name);
  if (existing) {
    return res.status(409).json({
      error: `Service '${name}' already exists`
    });
  }

  const service = {
    name,
    url,
    restart_cmd,
    interval: 10000,
    max_retries: 3,
    status: 'up',
    fail_count: 0,
    last_check: null,
    healed_count: 0
  };

  healerState.services.push(service);
  healerState.saveServices();

  res.status(201).json({ service });
});

// DELETE /api/watch/:name
app.delete('/api/watch/:name', (req, res) => {
  const { name } = req.params;
  const index = healerState.services.findIndex(s => s.name === name);

  if (index < 0) {
    return res.status(404).json({
      error: `Service '${name}' not found`
    });
  }

  const removed = healerState.services.splice(index, 1);
  healerState.saveServices();

  res.json({ removed: removed[0] });
});

// POST /api/heal/:name
app.post('/api/heal/:name', async (req, res) => {
  const { name } = req.params;
  const service = healerState.services.find(s => s.name === name);

  if (!service) {
    return res.status(404).json({
      error: `Service '${name}' not found`
    });
  }

  console.log(`[Healer] Manual heal triggered for: ${name}`);
  const result = healService(service);

  healerState.addHistory({
    service: name,
    action: 'manual_heal',
    success: result.success,
    error: result.error
  });

  if (result.success) {
    service.fail_count = 0;
    service.healed_count++;
    service.status = 'up';
  } else {
    service.status = 'failed';
  }

  healerState.saveServices();
  await recordHealEvent(name, result);

  res.json({
    service: name,
    result
  });
});

// GET /api/history
app.get('/api/history', (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  const history = healerState.history.slice(-limit);

  res.json({
    total: healerState.history.length,
    limit,
    history
  });
});

// 404
app.use((req, res) => {
  res.status(404).json({
    error: 'Not Found',
    path: req.path
  });
});

// ─── 서버 시작 ─────────────────────────────────────────────────────────────────

const server = app.listen(PORT, () => {
  console.log('');
  console.log('═══════════════════════════════════════════════════════════════════════');
  console.log('[AION Healer Agent] Starting...');
  console.log('═══════════════════════════════════════════════════════════════════════');
  console.log('');
  console.log(`HTTP Server: http://localhost:${PORT}`);
  console.log('');
  console.log('Endpoints:');
  console.log(`  GET    /health           → Healer status`);
  console.log(`  GET    /api/watch        → List monitored services`);
  console.log(`  POST   /api/watch        → Register service`);
  console.log(`  DELETE /api/watch/:name  → Unregister service`);
  console.log(`  POST   /api/heal/:name   → Manual heal`);
  console.log(`  GET    /api/history      → Heal history`);
  console.log('');
  console.log('═══════════════════════════════════════════════════════════════════════');
  console.log('');

  // 모니터링 시작
  healerState.loadServices();
  startMonitorLoop().catch(err => {
    console.error('[Healer] Monitor loop error:', err);
  });
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('[Healer] Shutting down gracefully...');
  server.close(() => {
    console.log('[Healer] Server closed');
    process.exit(0);
  });
});

module.exports = app;

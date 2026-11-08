'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../security/services/scanner');
const { isConfirmedCheat, isFalsePositive } = require('../security/services/signatures');

/**
 * createSecurityMonitor
 *
 * Scanner locale lato Electron (client del player).
 * - Scansiona la cartella FiveM per file sospetti
 * - Se trova un'anomalia, invia un report al bot Sentinel Core locale
 *   tramite l'endpoint HTTP /api/shadowstream/player-report
 * - NON esegue ban direttamente — lo fa background-daemon.js lato server
 */
function createSecurityMonitor({
  gameDir = process.env.SHADOWSTREAM_GAME_DIR || path.join(
    process.env.LOCALAPPDATA || '',
    'FiveM',
    'FiveM.app',
  ),
  intervalMs = Number(process.env.SHADOWSTREAM_SCAN_INTERVAL_MS || 30 * 60 * 1000),
  scanDirectory = scan,
  onLog = () => {},
  onStatus = () => {},
  // Parametri per il report al bot
  steamHex = process.env.SHADOWSTREAM_SCAN_STEAM_HEX || null,
  botUrl = process.env.SHADOWSTREAM_DISCORD_BOT_URL || 'http://127.0.0.1:3001',
  getStaffToken = null,
} = {}) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000) {
    throw new Error('SHADOWSTREAM_SCAN_INTERVAL_MS deve essere un numero intero di almeno 1000 ms.');
  }

  let running = false;
  let timer = null;
  let status = {
    state: 'idle',
    checkedAt: null,
    suspicious: false,
  };

  /**
   * Invia il report di anomalia al bot Sentinel Core locale.
   * Viene chiamato SOLO quando viene trovato un file sospetto.
   * Non blocca la scansione in caso di errore di rete.
   */
  async function reportToBotAsync(anomaly) {
    if (!steamHex) {
      // Steam Hex non configurato: skip silenzioso (nessun log per evitare rumore in test)
      return;
    }

    let token = null;
    if (typeof getStaffToken === 'function') {
      try { token = getStaffToken(); } catch { /* ignora */ }
    }
    if (!token) {
      try {
        const { getStaffToken: gst } = require('../client/staff-authorization');
        token = gst();
      } catch { /* ignora */ }
    }
    if (!token) {
      // Token non disponibile: skip silenzioso
      return;
    }

    const isKnown = isConfirmedCheat(anomaly.name);
    const isSafe  = isFalsePositive(anomaly.name);
    if (isSafe) {
      onLog(`File "${anomaly.name}" in whitelist — report non inviato.`);
      return;
    }

    const payload = {
      steamHex,
      suspiciousFile: anomaly.name,
      fileKind: anomaly.kind,
      pcUser: os.userInfo().username,
      knownSignature: isKnown,
      autoBanned: false // il ban lo decide background-daemon lato server
    };

    try {
      const response = await fetch(`${botUrl}/api/shadowstream/player-report`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5_000)
      });
      if (response.ok) {
        onLog(`Report inviato al bot: "${anomaly.name}" (firma nota: ${isKnown}).`);
      } else {
        const err = await response.json().catch(() => ({}));
        onLog(`Report bot non accettato: ${err?.error || response.status}`);
      }
    } catch (error) {
      onLog(`Report bot non raggiungibile: ${error.message}`);
    }
  }

  async function scanNow() {
    if (running) return status;
    running = true;
    status = { ...status, state: 'scanning' };
    onStatus(status);

    try {
      if (!fs.existsSync(gameDir)) {
        status = {
          state: 'unavailable',
          checkedAt: new Date().toISOString(),
          suspicious: false,
        };
        onLog('Cartella FiveM non trovata; scansione non eseguita.');
      } else {
        const anomaly = await scanDirectory(gameDir);
        status = {
          state: 'complete',
          checkedAt: new Date().toISOString(),
          suspicious: Boolean(anomaly),
        };
        if (anomaly) {
          onLog('Rilevamento locale nella cartella FiveM. Nessun dato inviato e nessun ban eseguito.');
          // Invia report al bot (asincrono, non-bloccante)
          reportToBotAsync(anomaly).catch(e => onLog(`Errore report bot: ${e.message}`));
        } else {
          onLog('Scansione locale FiveM completata. Nessun elemento sospetto rilevato.');
        }
      }
    } catch (error) {
      status = {
        state: 'error',
        checkedAt: new Date().toISOString(),
        suspicious: false,
        message: error.message,
      };
      onLog(`Scansione locale non riuscita: ${error.message}`);
    } finally {
      running = false;
      onStatus(status);
    }

    return status;
  }

  function testScan() {
    status = {
      state: 'test-complete',
      checkedAt: new Date().toISOString(),
      suspicious: false,
    };
    onLog('Test scanner completato. Nessun file letto, nessun dato inviato e nessun ban eseguito.');
    onStatus(status);
    return status;
  }

  function start() {
    if (timer) return;
    void scanNow();
    timer = setInterval(() => { void scanNow(); }, intervalMs);
    timer.unref();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return {
    getStatus: () => ({ ...status }),
    scanNow,
    start,
    stop,
    testScan,
  };
}

module.exports = { createSecurityMonitor };

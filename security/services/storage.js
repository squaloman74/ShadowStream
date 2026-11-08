const fs = require('fs');
const path = require('path');
const { isIP } = require('net');
const config = require('../config');

// ---------------------------------------------------------------------------
// Validazione interna hash SHA-256
// ---------------------------------------------------------------------------
function isValidSha256(value) {
    return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function formatLocalTimestamp(date = new Date()) {
    const parts = new Intl.DateTimeFormat('it-IT', {
        timeZone: 'Europe/Rome',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(date);
    const value = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
    return `${value.day}/${value.month}/${value.year}, ${value.hour}:${value.minute}:${value.second}`;
}

// ---------------------------------------------------------------------------
// Lettura/scrittura atomica di active-bans.json
// La struttura sul disco è: { bans: { [steamHex]: BanRecord } }
// dove BanRecord può includere il campo opzionale "unbanTokenHash" (SHA-256)
// ---------------------------------------------------------------------------
function loadBanState() {
    if (!fs.existsSync(config.stateFile)) return { bans: {} };

    const parsed = JSON.parse(fs.readFileSync(config.stateFile, 'utf8'));
    if (!parsed || typeof parsed.bans !== 'object' || Array.isArray(parsed.bans)) {
        throw new Error(`Formato non valido nello stato dei ban: ${config.stateFile}`);
    }
    for (const [steamHex, ban] of Object.entries(parsed.bans)) {
        if (
            !/^[0-9a-f]{15,17}$/.test(steamHex) ||
            !ban ||
            (ban.detectedFile !== null && typeof ban.detectedFile !== 'string') ||
            (ban.steamName !== undefined && typeof ban.steamName !== 'string') ||
            typeof ban.remoteAddress !== 'string' ||
            (isIP(ban.remoteAddress) === 0 && ban.remoteAddress !== '0.0.0.0/0') ||
            (ban.unbanTokenHash !== undefined && !isValidSha256(ban.unbanTokenHash))
        ) {
            throw new Error(`Record ban non valido nello stato: ${steamHex}`);
        }
    }
    return parsed;
}

function saveBanState(bans) {
    fs.mkdirSync(config.stateDir, { recursive: true });
    const tempFile = `${config.stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(tempFile, `${JSON.stringify({ bans }, null, 2)}\n`, { encoding: 'utf8' });
    fs.renameSync(tempFile, config.stateFile);
}

function upsertBan(steamHex, ban) {
    const { bans } = loadBanState();
    const nextBans = { ...bans, [steamHex]: ban };
    saveBanState(nextBans);
    return ban;
}

function removeBan(steamHex) {
    const { bans } = loadBanState();
    const ban = bans[steamHex] || null;
    if (!ban) return null;
    const nextBans = { ...bans };
    delete nextBans[steamHex];
    saveBanState(nextBans);
    return ban;
}

// ---------------------------------------------------------------------------
// saveBanHash / getBanHash / removeBanHash
//
// Persistono l'hash SHA-256 del token di sban all'interno del record ban
// corrispondente in active-bans.json (scrittura atomica).
// Il token in chiaro viene inviato SOLO su Discord e non viene mai scritto
// su disco — solo il suo hash SHA-256 viene salvato qui.
// ---------------------------------------------------------------------------

/**
 * Salva l'hash SHA-256 del token di sban per uno Steam Hex.
 * Se il record ban esiste già, aggiunge/aggiorna solo "unbanTokenHash".
 * Se il record non esiste ancora (raro: evento ban non ancora persistito),
 * crea un record minimale che verrà arricchito dal daemon al prossimo ciclo.
 *
 * @param {string} steamHex  - Steam Hex normalizzato (15-17 char esadecimali)
 * @param {string} tokenHash - Hash SHA-256 del token di sban (64 char esadecimali)
 */
function saveBanHash(steamHex, tokenHash) {
    if (!/^[0-9a-f]{15,17}$/.test(steamHex)) {
        throw new TypeError(`saveBanHash: Steam Hex non valido: ${steamHex}`);
    }
    if (!isValidSha256(tokenHash)) {
        throw new TypeError('saveBanHash: il tokenHash deve essere un hash SHA-256 esadecimale a 64 caratteri.');
    }

    const { bans } = loadBanState();
    const existing = bans[steamHex];
    const updatedRecord = existing
        ? { ...existing, unbanTokenHash: tokenHash }
        : {
            // Record minimale — il daemon lo completerà al prossimo ciclo di scansione
            detectedFile: null,
            detectedKind: null,
            steamName: 'Non registrato',
            reason: 'Ban in attesa di conferma daemon',
            source: 'sentinel',
            remoteAddress: '0.0.0.0/0',
            createdAt: new Date().toISOString(),
            unbanTokenHash: tokenHash
          };

    saveBanState({ ...bans, [steamHex]: updatedRecord });
}

/**
 * Recupera l'hash SHA-256 del token di sban per uno Steam Hex.
 *
 * @param {string} steamHex
 * @returns {string|null} hash SHA-256 oppure null se non presente
 */
function getBanHash(steamHex) {
    if (!/^[0-9a-f]{15,17}$/.test(steamHex)) return null;
    const { bans } = loadBanState();
    const ban = bans[steamHex];
    return (ban && isValidSha256(ban.unbanTokenHash)) ? ban.unbanTokenHash : null;
}

/**
 * Rimuove l'hash di sban dal record ban (senza rimuovere il ban stesso).
 * Va chiamato dopo che uno sblocco è stato eseguito con successo.
 *
 * @param {string} steamHex
 */
function removeBanHash(steamHex) {
    if (!/^[0-9a-f]{15,17}$/.test(steamHex)) return;
    const { bans } = loadBanState();
    const existing = bans[steamHex];
    if (!existing || !existing.unbanTokenHash) return;
    const { unbanTokenHash: _removed, ...rest } = existing;
    saveBanState({ ...bans, [steamHex]: rest });
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------
function appendAuditLog(message) {
    fs.mkdirSync(config.logDir, { recursive: true });
    fs.appendFileSync(
        config.logFile,
        `[${formatLocalTimestamp()}] ${String(message).replace(/[\r\n]/g, ' ')}\n`,
        'utf8'
    );
}

function readAuditLog(limit) {
    if (!fs.existsSync(config.logFile)) return [];
    return fs.readFileSync(config.logFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-limit);
}

// ---------------------------------------------------------------------------
// Staff token
// ---------------------------------------------------------------------------
function readStaffToken() {
    if (!fs.existsSync(config.staffTokenFile)) return null;
    const savedToken = fs.readFileSync(config.staffTokenFile, 'utf8').trim();
    const match = /^\[[^\]]+\] ([A-Za-z0-9_-]{43})$/.exec(savedToken);
    if (!match) {
        throw new Error(`Token staff non valido in ${config.staffTokenFile}; correggi o rimuovi il file per generarne uno nuovo.`);
    }
    return match[1];
}

function writeStaffToken(token) {
    fs.mkdirSync(path.dirname(config.staffTokenFile), { recursive: true });
    fs.writeFileSync(
        config.staffTokenFile,
        `[${formatLocalTimestamp()}] ${token}\n`,
        { encoding: 'utf8', mode: 0o600, flag: 'wx' }
    );
}

module.exports = {
    appendAuditLog,
    formatLocalTimestamp,
    getBanHash,
    loadBanState,
    readAuditLog,
    readStaffToken,
    removeBan,
    removeBanHash,
    saveBanHash,
    saveBanState,
    upsertBan,
    writeStaffToken
};

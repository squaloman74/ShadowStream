'use strict';

/**
 * security/services/signatures.js
 *
 * Gestisce la lista persistente delle firme cheat confermate e della whitelist.
 *
 * Struttura confirmed-cheats.json:
 *   { signatures: { [fileName]: { confirmations: [{ staffId, confirmedAt, reason }], addedAt } } }
 *
 * Struttura whitelist.json:
 *   { entries: { [fileName]: { staffId, addedAt, reason } } }
 *
 * Scrittura sempre atomica: .tmp + rename.
 * Soglia di auto-ban configurabile (default 2 staff diversi).
 */

const fs   = require('fs');
const path = require('path');
const config = require('../config');

const CHEATS_FILE    = path.join(config.stateDir, 'confirmed-cheats.json');
const WHITELIST_FILE = path.join(config.stateDir, 'whitelist.json');
const AUTO_BAN_THRESHOLD = Number(process.env.SHADOWSTREAM_AUTOBAN_THRESHOLD) || 2;

// ---------------------------------------------------------------------------
// Helpers atomici
// ---------------------------------------------------------------------------
function atomicWrite(filePath, data) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8' });
    fs.renameSync(tmp, filePath);
}

function normalizeFileName(fileName) {
    // Accetta solo nomi senza path traversal
    const name = path.basename(String(fileName || '')).trim().toLowerCase();
    if (!name || name === '.' || name === '..') return null;
    return name;
}

// ---------------------------------------------------------------------------
// Firme cheat confermate
// ---------------------------------------------------------------------------
function loadCheats() {
    if (!fs.existsSync(CHEATS_FILE)) return { signatures: {} };
    try {
        const parsed = JSON.parse(fs.readFileSync(CHEATS_FILE, 'utf8'));
        if (!parsed || typeof parsed.signatures !== 'object' || Array.isArray(parsed.signatures)) {
            throw new Error('Formato confirmed-cheats.json non valido.');
        }
        return parsed;
    } catch (error) {
        console.error('[Signatures] Errore lettura confirmed-cheats.json:', error.message);
        return { signatures: {} };
    }
}

function saveCheats(data) {
    atomicWrite(CHEATS_FILE, data);
}

/**
 * Aggiunge una conferma staff per una firma file.
 * Ogni staff può confermare una sola volta lo stesso file.
 *
 * @param {string} fileName  - nome del file sospetto (basename)
 * @param {string} staffId   - Discord ID dello staff che conferma
 * @param {string} reason    - motivazione della conferma
 * @returns {{ added: boolean, totalConfirmations: number, autoBanReady: boolean }}
 */
function addConfirmedSignature(fileName, staffId, reason = '') {
    const name = normalizeFileName(fileName);
    if (!name) throw new TypeError('Nome file firma non valido.');
    if (typeof staffId !== 'string' || !staffId) throw new TypeError('staffId richiesto.');

    const data = loadCheats();
    const existing = data.signatures[name] || { confirmations: [], addedAt: new Date().toISOString() };

    // Un singolo staff non può confermare due volte lo stesso file
    if (existing.confirmations.some(c => c.staffId === staffId)) {
        return {
            added: false,
            totalConfirmations: existing.confirmations.length,
            autoBanReady: existing.confirmations.length >= AUTO_BAN_THRESHOLD
        };
    }

    existing.confirmations.push({
        staffId,
        confirmedAt: new Date().toISOString(),
        reason: String(reason).slice(0, 200).trim() || 'Confermato dallo staff'
    });

    data.signatures[name] = existing;
    saveCheats(data);

    return {
        added: true,
        totalConfirmations: existing.confirmations.length,
        autoBanReady: existing.confirmations.length >= AUTO_BAN_THRESHOLD
    };
}

/**
 * Rimuove una firma dalla lista cheat (revoca manuale staff).
 * @param {string} fileName
 * @returns {boolean} true se rimossa, false se non esisteva
 */
function removeConfirmedSignature(fileName) {
    const name = normalizeFileName(fileName);
    if (!name) return false;
    const data = loadCheats();
    if (!data.signatures[name]) return false;
    delete data.signatures[name];
    saveCheats(data);
    return true;
}

/**
 * Controlla se un file è confermato come cheat (soglia raggiunta).
 * @param {string} fileName
 * @returns {boolean}
 */
function isConfirmedCheat(fileName) {
    const name = normalizeFileName(fileName);
    if (!name) return false;
    const data = loadCheats();
    const sig = data.signatures[name];
    return !!(sig && sig.confirmations.length >= AUTO_BAN_THRESHOLD);
}

/**
 * Ritorna tutti i dettagli di una firma confermata.
 * @param {string} fileName
 * @returns {object|null}
 */
function getSignatureDetails(fileName) {
    const name = normalizeFileName(fileName);
    if (!name) return null;
    const data = loadCheats();
    return data.signatures[name] ?? null;
}

/**
 * Lista tutte le firme con il loro stato.
 * @returns {Array<{ fileName, totalConfirmations, autoBanReady, addedAt }>}
 */
function listSignatures() {
    const data = loadCheats();
    return Object.entries(data.signatures).map(([fileName, sig]) => ({
        fileName,
        totalConfirmations: sig.confirmations.length,
        autoBanReady: sig.confirmations.length >= AUTO_BAN_THRESHOLD,
        addedAt: sig.addedAt,
        confirmations: sig.confirmations
    }));
}

// ---------------------------------------------------------------------------
// Whitelist (falsi positivi)
// ---------------------------------------------------------------------------
function loadWhitelist() {
    if (!fs.existsSync(WHITELIST_FILE)) return { entries: {} };
    try {
        const parsed = JSON.parse(fs.readFileSync(WHITELIST_FILE, 'utf8'));
        if (!parsed || typeof parsed.entries !== 'object' || Array.isArray(parsed.entries)) {
            throw new Error('Formato whitelist.json non valido.');
        }
        return parsed;
    } catch (error) {
        console.error('[Signatures] Errore lettura whitelist.json:', error.message);
        return { entries: {} };
    }
}

function saveWhitelist(data) {
    atomicWrite(WHITELIST_FILE, data);
}

/**
 * Aggiunge un file alla whitelist (falso positivo confermato dallo staff).
 * @param {string} fileName
 * @param {string} staffId
 * @param {string} reason
 */
function addWhitelistEntry(fileName, staffId, reason = '') {
    const name = normalizeFileName(fileName);
    if (!name) throw new TypeError('Nome file whitelist non valido.');

    const data = loadWhitelist();
    data.entries[name] = {
        staffId,
        addedAt: new Date().toISOString(),
        reason: String(reason).slice(0, 200).trim() || 'Falso positivo confermato'
    };
    saveWhitelist(data);

    // Rimuove anche dalla lista cheat se presente (revoca automatica)
    removeConfirmedSignature(name);
}

/**
 * Rimuove un file dalla whitelist.
 * @param {string} fileName
 * @returns {boolean}
 */
function removeWhitelistEntry(fileName) {
    const name = normalizeFileName(fileName);
    if (!name) return false;
    const data = loadWhitelist();
    if (!data.entries[name]) return false;
    delete data.entries[name];
    saveWhitelist(data);
    return true;
}

/**
 * Controlla se un file è in whitelist (falso positivo).
 * @param {string} fileName
 * @returns {boolean}
 */
function isFalsePositive(fileName) {
    const name = normalizeFileName(fileName);
    if (!name) return false;
    const data = loadWhitelist();
    return !!(data.entries[name]);
}

/**
 * Lista tutti i file in whitelist.
 */
function listWhitelist() {
    const data = loadWhitelist();
    return Object.entries(data.entries).map(([fileName, entry]) => ({
        fileName,
        staffId: entry.staffId,
        addedAt: entry.addedAt,
        reason: entry.reason
    }));
}

module.exports = {
    AUTO_BAN_THRESHOLD,
    addConfirmedSignature,
    addWhitelistEntry,
    getSignatureDetails,
    isConfirmedCheat,
    isFalsePositive,
    listSignatures,
    listWhitelist,
    normalizeFileName,
    removeConfirmedSignature,
    removeWhitelistEntry
};

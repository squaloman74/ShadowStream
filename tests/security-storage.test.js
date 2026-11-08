'use strict';

/**
 * Test unitari per security/services/storage.js
 * Verifica: saveBanHash, getBanHash, removeBanHash, persistenza atomica
 * e comportamento del campo DATA_DIR in config.js.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// ---------------------------------------------------------------------------
// Helper: crea una directory temporanea e restituisce un'istanza isolata
// di storage.js (con config sovrascritta via SHADOWSTREAM_DATA_DIR)
// ---------------------------------------------------------------------------
function createIsolatedStorage(tmpDir) {
    // Pulisce la cache dei moduli per ottenere istanze fresche
    for (const key of Object.keys(require.cache)) {
        if (
            key.includes('security\\services\\storage') ||
            key.includes('security/services/storage') ||
            key.includes('security\\config') ||
            key.includes('security/config')
        ) {
            delete require.cache[key];
        }
    }

    process.env.SHADOWSTREAM_DATA_DIR = tmpDir;
    const storage = require('../security/services/storage');
    return storage;
}

function teardown(tmpDir) {
    delete process.env.SHADOWSTREAM_DATA_DIR;
    for (const key of Object.keys(require.cache)) {
        if (
            key.includes('security\\services\\storage') ||
            key.includes('security/services/storage') ||
            key.includes('security\\config') ||
            key.includes('security/config')
        ) {
            delete require.cache[key];
        }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
}

function makeSha256() {
    return crypto.createHash('sha256').update(crypto.randomBytes(32)).digest('hex');
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('saveBanHash: persiste l\'hash SHA-256 su active-bans.json (scrittura atomica)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-storage-'));
    try {
        const storage = createIsolatedStorage(tmpDir);
        const steamHex = '110000100000001';
        const hash = makeSha256();

        storage.saveBanHash(steamHex, hash);

        const stateFile = path.join(tmpDir, 'data', 'active-bans.json');
        assert.ok(fs.existsSync(stateFile), 'active-bans.json deve esistere dopo saveBanHash');

        const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(parsed.bans[steamHex].unbanTokenHash, hash, 'L\'hash deve coincidere con quello salvato');
    } finally {
        teardown(tmpDir);
    }
});

test('saveBanHash: aggiorna l\'hash senza distruggere il resto del record ban', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-storage-'));
    try {
        const storage = createIsolatedStorage(tmpDir);
        const steamHex = '110000100000002';

        // Inserisci prima un ban completo
        storage.upsertBan(steamHex, {
            detectedFile: null,
            detectedKind: null,
            steamName: 'TestPlayer',
            reason: 'Cheat rilevato',
            source: 'scan',
            remoteAddress: '203.0.113.10',
            createdAt: new Date().toISOString()
        });

        const hash = makeSha256();
        storage.saveBanHash(steamHex, hash);

        const { bans } = storage.loadBanState();
        assert.equal(bans[steamHex].unbanTokenHash, hash);
        // I campi pre-esistenti devono rimanere intatti
        assert.equal(bans[steamHex].steamName, 'TestPlayer');
        assert.equal(bans[steamHex].remoteAddress, '203.0.113.10');
        assert.equal(bans[steamHex].source, 'scan');
    } finally {
        teardown(tmpDir);
    }
});

test('getBanHash: restituisce l\'hash corretto dopo saveBanHash', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-storage-'));
    try {
        const storage = createIsolatedStorage(tmpDir);
        const steamHex = '110000100000003';
        const hash = makeSha256();

        storage.saveBanHash(steamHex, hash);
        assert.equal(storage.getBanHash(steamHex), hash);
    } finally {
        teardown(tmpDir);
    }
});

test('getBanHash: restituisce null per uno Steam Hex senza hash', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-storage-'));
    try {
        const storage = createIsolatedStorage(tmpDir);
        assert.equal(storage.getBanHash('110000100000099'), null);
    } finally {
        teardown(tmpDir);
    }
});

test('removeBanHash: rimuove il campo unbanTokenHash senza rimuovere il ban', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-storage-'));
    try {
        const storage = createIsolatedStorage(tmpDir);
        const steamHex = '110000100000004';
        const hash = makeSha256();

        storage.saveBanHash(steamHex, hash);
        assert.equal(storage.getBanHash(steamHex), hash);

        storage.removeBanHash(steamHex);

        assert.equal(storage.getBanHash(steamHex), null, 'L\'hash deve essere rimosso');
        // Ma il record ban deve ancora esistere
        const { bans } = storage.loadBanState();
        assert.ok(steamHex in bans, 'Il ban deve ancora esistere dopo removeBanHash');
    } finally {
        teardown(tmpDir);
    }
});

test('saveBanHash: rifiuta un Steam Hex non valido', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-storage-'));
    try {
        const storage = createIsolatedStorage(tmpDir);
        const hash = makeSha256();

        assert.throws(
            () => storage.saveBanHash('INVALID', hash),
            /Steam Hex non valido/
        );
        assert.throws(
            () => storage.saveBanHash('', hash),
            /Steam Hex non valido/
        );
    } finally {
        teardown(tmpDir);
    }
});

test('saveBanHash: rifiuta un hash non SHA-256', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-storage-'));
    try {
        const storage = createIsolatedStorage(tmpDir);

        assert.throws(
            () => storage.saveBanHash('110000100000005', 'tooshort'),
            /tokenHash/
        );
        assert.throws(
            () => storage.saveBanHash('110000100000005', 'z'.repeat(64)), // non esadecimale
            /tokenHash/
        );
    } finally {
        teardown(tmpDir);
    }
});

test('saveBanHash: scrittura atomica (nessun file .tmp residuo)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-storage-'));
    try {
        const storage = createIsolatedStorage(tmpDir);
        const steamHex = '110000100000006';

        storage.saveBanHash(steamHex, makeSha256());

        const dataDir = path.join(tmpDir, 'data');
        const residualTmp = fs.readdirSync(dataDir).filter(f => f.endsWith('.tmp'));
        assert.deepEqual(residualTmp, [], 'Non devono rimanere file .tmp dopo la scrittura');
    } finally {
        teardown(tmpDir);
    }
});

test('config: DATA_DIR non punta mai dentro app.asar in produzione', () => {
    // Verifica che il fallback di config.js sia path.resolve(__dirname, '..', 'security')
    // e non __dirname, che in un bundle punterebbe dentro app.asar (read-only)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-config-'));
    try {
        // Elimina la variabile d'ambiente per testare il percorso di default
        const saved = process.env.SHADOWSTREAM_DATA_DIR;
        delete process.env.SHADOWSTREAM_DATA_DIR;

        // Pulisce la cache
        for (const key of Object.keys(require.cache)) {
            if (key.includes('security\\config') || key.includes('security/config')) {
                delete require.cache[key];
            }
        }

        const config = require('../security/config');

        // Il percorso non deve contenere "app.asar"
        assert.ok(
            !config.dataDir.includes('app.asar'),
            `DATA_DIR non deve essere dentro app.asar: ${config.dataDir}`
        );

        // Deve essere un percorso assoluto
        assert.ok(
            path.isAbsolute(config.dataDir),
            `DATA_DIR deve essere un percorso assoluto: ${config.dataDir}`
        );

        // Deve terminare con la cartella "security"
        assert.equal(
            path.basename(config.dataDir),
            'security',
            `DATA_DIR deve terminare con 'security', ottenuto: ${config.dataDir}`
        );

        if (saved !== undefined) process.env.SHADOWSTREAM_DATA_DIR = saved;
    } finally {
        // Ripristina la cache
        for (const key of Object.keys(require.cache)) {
            if (key.includes('security\\config') || key.includes('security/config')) {
                delete require.cache[key];
            }
        }
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

'use strict';

/**
 * Test unitari per security/services/signatures.js
 * Copre: addConfirmedSignature, getBanHash, isConfirmedCheat, isFalsePositive,
 *        addWhitelistEntry, removeConfirmedSignature, removeWhitelistEntry,
 *        listSignatures, listWhitelist, normalizeFileName, soglia auto-ban.
 */

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('node:fs');
const os     = require('node:os');
const path   = require('node:path');

// Helper: ambiente isolato per ogni test
function withIsolatedSignatures(fn) {
    return async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-sigs-'));
        // Pulisce cache moduli
        for (const key of Object.keys(require.cache)) {
            if (key.includes('security\\services\\signatures') || key.includes('security/services/signatures') ||
                key.includes('security\\config') || key.includes('security/config') ||
                key.includes('security\\services\\storage') || key.includes('security/services/storage')) {
                delete require.cache[key];
            }
        }
        process.env.SHADOWSTREAM_DATA_DIR = tmpDir;
        process.env.SHADOWSTREAM_AUTOBAN_THRESHOLD = '2';
        const sigs = require('../security/services/signatures');
        try {
            await fn(sigs, tmpDir);
        } finally {
            delete process.env.SHADOWSTREAM_DATA_DIR;
            delete process.env.SHADOWSTREAM_AUTOBAN_THRESHOLD;
            for (const key of Object.keys(require.cache)) {
                if (key.includes('security\\services\\signatures') || key.includes('security/services/signatures') ||
                    key.includes('security\\config') || key.includes('security/config')) {
                    delete require.cache[key];
                }
            }
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    };
}

// -------------------------------------------------------------------------
test('normalizeFileName: rimuove path traversal e normalizza in lowercase',
    withIsolatedSignatures(async (sigs) => {
        assert.equal(sigs.normalizeFileName('Eulen.DLL'), 'eulen.dll');
        assert.equal(sigs.normalizeFileName('../../../evil.dll'), 'evil.dll');
        assert.equal(sigs.normalizeFileName('C:\\cheat\\stand.dll'), 'stand.dll');
        assert.equal(sigs.normalizeFileName(''), null);
        assert.equal(sigs.normalizeFileName('..'), null);
    })
);

test('addConfirmedSignature: prima conferma aggiunta correttamente',
    withIsolatedSignatures(async (sigs, tmpDir) => {
        const result = sigs.addConfirmedSignature('eulen.dll', 'staff-001', 'Cheat confermato');
        assert.equal(result.added, true);
        assert.equal(result.totalConfirmations, 1);
        assert.equal(result.autoBanReady, false); // soglia = 2

        const dataFile = path.join(tmpDir, 'data', 'confirmed-cheats.json');
        assert.ok(fs.existsSync(dataFile), 'confirmed-cheats.json deve esistere');
        const data = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
        assert.equal(data.signatures['eulen.dll'].confirmations.length, 1);
        assert.equal(data.signatures['eulen.dll'].confirmations[0].staffId, 'staff-001');
    })
);

test('addConfirmedSignature: stessa firma da staff diversi raggiunge soglia auto-ban',
    withIsolatedSignatures(async (sigs) => {
        sigs.addConfirmedSignature('stand.dll', 'staff-A', 'primo test');
        const result = sigs.addConfirmedSignature('stand.dll', 'staff-B', 'secondo test');
        assert.equal(result.added, true);
        assert.equal(result.totalConfirmations, 2);
        assert.equal(result.autoBanReady, true); // soglia raggiunta
        assert.equal(sigs.isConfirmedCheat('stand.dll'), true);
    })
);

test('addConfirmedSignature: stesso staff non può confermare due volte',
    withIsolatedSignatures(async (sigs) => {
        sigs.addConfirmedSignature('lynx.dll', 'staff-X', 'prima');
        const result = sigs.addConfirmedSignature('lynx.dll', 'staff-X', 'duplicato');
        assert.equal(result.added, false);
        assert.equal(result.totalConfirmations, 1);
        assert.equal(sigs.isConfirmedCheat('lynx.dll'), false); // sotto soglia
    })
);

test('isConfirmedCheat: false per file non in lista',
    withIsolatedSignatures(async (sigs) => {
        assert.equal(sigs.isConfirmedCheat('nonexistent.dll'), false);
    })
);

test('removeConfirmedSignature: rimuove il file dalla lista cheat',
    withIsolatedSignatures(async (sigs) => {
        sigs.addConfirmedSignature('kiddions.dll', 'staff-1', 'test');
        sigs.addConfirmedSignature('kiddions.dll', 'staff-2', 'test');
        assert.equal(sigs.isConfirmedCheat('kiddions.dll'), true);

        const removed = sigs.removeConfirmedSignature('kiddions.dll');
        assert.equal(removed, true);
        assert.equal(sigs.isConfirmedCheat('kiddions.dll'), false);
    })
);

test('removeConfirmedSignature: ritorna false per file non esistente',
    withIsolatedSignatures(async (sigs) => {
        assert.equal(sigs.removeConfirmedSignature('ghost.dll'), false);
    })
);

test('addWhitelistEntry: aggiunge alla whitelist e rimuove da cheat',
    withIsolatedSignatures(async (sigs) => {
        // Prima confirma come cheat
        sigs.addConfirmedSignature('adhesive.dll', 'staff-1', 'errore');
        sigs.addConfirmedSignature('adhesive.dll', 'staff-2', 'errore');
        assert.equal(sigs.isConfirmedCheat('adhesive.dll'), true);

        // Poi whitelist (falso positivo)
        sigs.addWhitelistEntry('adhesive.dll', 'staff-3', 'File legittimo FiveM');
        assert.equal(sigs.isFalsePositive('adhesive.dll'), true);
        // Deve anche essere rimosso dalla lista cheat
        assert.equal(sigs.isConfirmedCheat('adhesive.dll'), false);
    })
);

test('isFalsePositive: false per file non in whitelist',
    withIsolatedSignatures(async (sigs) => {
        assert.equal(sigs.isFalsePositive('unknown.dll'), false);
    })
);

test('removeWhitelistEntry: rimuove il file dalla whitelist',
    withIsolatedSignatures(async (sigs) => {
        sigs.addWhitelistEntry('citizen.dll', 'staff-1', 'legittimo');
        assert.equal(sigs.isFalsePositive('citizen.dll'), true);

        const removed = sigs.removeWhitelistEntry('citizen.dll');
        assert.equal(removed, true);
        assert.equal(sigs.isFalsePositive('citizen.dll'), false);
    })
);

test('listSignatures: elenca tutte le firme con stato auto-ban',
    withIsolatedSignatures(async (sigs) => {
        sigs.addConfirmedSignature('eulen.dll', 'staff-1', 'test');
        sigs.addConfirmedSignature('eulen.dll', 'staff-2', 'test');
        sigs.addConfirmedSignature('stand.dll', 'staff-1', 'test'); // sotto soglia

        const list = sigs.listSignatures();
        assert.equal(list.length, 2);
        const eulen = list.find(s => s.fileName === 'eulen.dll');
        const stand = list.find(s => s.fileName === 'stand.dll');
        assert.ok(eulen);
        assert.equal(eulen.autoBanReady, true);
        assert.ok(stand);
        assert.equal(stand.autoBanReady, false);
    })
);

test('listWhitelist: elenca tutti i falsi positivi',
    withIsolatedSignatures(async (sigs) => {
        sigs.addWhitelistEntry('adhesive.dll', 'staff-1', 'FiveM legittimo');
        sigs.addWhitelistEntry('citizen.dll', 'staff-2', 'FiveM core');

        const list = sigs.listWhitelist();
        assert.equal(list.length, 2);
        assert.ok(list.some(e => e.fileName === 'adhesive.dll'));
        assert.ok(list.some(e => e.fileName === 'citizen.dll'));
    })
);

test('scrittura atomica: nessun file .tmp residuo dopo operazioni',
    withIsolatedSignatures(async (sigs, tmpDir) => {
        sigs.addConfirmedSignature('test.dll', 'staff-1', 'test');
        sigs.addWhitelistEntry('safe.dll', 'staff-1', 'safe');

        const dataDir = path.join(tmpDir, 'data');
        if (fs.existsSync(dataDir)) {
            const tmpFiles = fs.readdirSync(dataDir).filter(f => f.endsWith('.tmp'));
            assert.deepEqual(tmpFiles, []);
        }
    })
);

test('addConfirmedSignature: rifiuta nome file non valido',
    withIsolatedSignatures(async (sigs) => {
        assert.throws(() => sigs.addConfirmedSignature('', 'staff-1', ''), /non valido/i);
        assert.throws(() => sigs.addConfirmedSignature('..', 'staff-1', ''), /non valido/i);
    })
);

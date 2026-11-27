'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const authManager = require('../client/auth-manager');

test('Session Guard & Revocation: recordRevocation and isRevoked', () => {
    const testUser = 'revoked_test_user_' + Date.now();
    assert.equal(authManager.isRevoked(testUser), false);

    authManager.recordRevocation(testUser);
    assert.equal(authManager.isRevoked(testUser), true);

    // Tentativo di login con utente revocato deve essere respinto
    const loginRes = authManager.login(testUser, 'anyPassword');
    assert.equal(loginRes.success, false);
    assert.match(loginRes.error, /revocato/i);

    // Pulizia
    authManager.clearRevocation(testUser);
    assert.equal(authManager.isRevoked(testUser), false);
});

test('Session Guard: removeStaff emette evento staff-revoked e registra revoca', () => {
    const staffUser = 'mod_killswitch_' + Date.now();
    const vaultPath = path.join(process.env.APPDATA || require('os').homedir(), 'ShadowStream', 'security', 'users.vault');

    // Assicurati che esista sessione owner
    authManager.startSession({ username: 'Owner', role: 'owner' });

    // Aggiungi staff
    const addRes = authManager.addStaff(staffUser, 'password123', 'moderator');
    assert.equal(addRes.success, true);
    assert.equal(authManager.isRevoked(staffUser), false);

    let eventReceived = null;
    const listener = (evt) => { eventReceived = evt; };
    authManager.authEvents.once('staff-revoked', listener);

    // Revoca da parte dell'Owner
    const removeRes = authManager.removeStaff(staffUser);
    assert.equal(removeRes.success, true);

    // Verifica che l'evento push sia stato emesso immediatamente
    assert.ok(eventReceived, 'Evento staff-revoked non emesso');
    assert.equal(eventReceived.username, staffUser.toLowerCase());

    // Verifica che sia marcato come revocato
    assert.equal(authManager.isRevoked(staffUser), true);

    // Pulizia
    authManager.clearRevocation(staffUser);
    authManager.endSession();
});

test('Packaging Integrity: Sentinel Core Pro non include mail-service o codice admin', () => {
    const proConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'client', 'electron-builder-pro.json'), 'utf8'));
    assert.equal(proConfig.productName, 'Sentinel Core Pro');
    assert.ok(!proConfig.files.includes('mail-service.js'), 'mail-service.js NON deve essere presente in Sentinel Core Pro');
    assert.ok(!proConfig.files.includes('index-premium.html'), 'index-premium.html NON deve essere presente in Sentinel Core Pro');
    assert.ok(proConfig.files.includes('index-pro.html'), 'index-pro.html deve essere presente in Sentinel Core Pro');

    const proHtml = fs.readFileSync(path.join(__dirname, '..', 'client', 'index-pro.html'), 'utf8');
    assert.doesNotMatch(proHtml, /id="staffDialog"/, 'staffDialog non deve esistere in index-pro.html');
    assert.doesNotMatch(proHtml, /id="settingsDialog"/, 'settingsDialog non deve esistere in index-pro.html');
    assert.doesNotMatch(proHtml, /id="staffBtn"/, 'staffBtn non deve esistere in index-pro.html');
    assert.doesNotMatch(proHtml, /id="settingsBtn"/, 'settingsBtn non deve esistere in index-pro.html');
    assert.doesNotMatch(proHtml, /id="regPanel"/, 'regPanel non deve esistere in index-pro.html');
    assert.doesNotMatch(proHtml, /id="recoveryPanel"/, 'recoveryPanel non deve esistere in index-pro.html');
});

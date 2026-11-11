'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ITERATIONS = 310_000;
const KEY_LENGTH = 64;
const DIGEST = 'sha512';
const SALT_BYTES = 32;
const SESSION_TIMEOUT_MS = 15 * 60 * 1000; // 15 minuti di inattività

const vaultDir = path.join(process.env.APPDATA || require('os').homedir(), 'ShadowStream', 'security');
const usersVaultPath = path.join(vaultDir, 'users.vault');

// Retrocompatibilità con vecchio vault.auth
const legacyVaultPath = path.join(vaultDir, 'vault.auth');

const VALID_ROLES = ['owner', 'admin', 'moderator', 'helper'];

let currentSession = null; // { username, role, loginAt }
let lastActivityTimestamp = 0;

function ensureDir() {
    fs.mkdirSync(vaultDir, { recursive: true });
}

function loadVault() {
    ensureDir();
    if (fs.existsSync(usersVaultPath)) {
        try {
            const raw = fs.readFileSync(usersVaultPath, 'utf8');
            const data = JSON.parse(raw);
            if (Array.isArray(data.users)) return data;
        } catch (e) {
            console.error('[Auth] Errore lettura users.vault:', e.message);
        }
    }

    // Migrazione legacy se esiste vault.auth e non users.vault
    if (fs.existsSync(legacyVaultPath)) {
        try {
            const oldVault = JSON.parse(fs.readFileSync(legacyVaultPath, 'utf8'));
            if (oldVault.hash && oldVault.salt) {
                const migrated = {
                    version: 2,
                    users: [
                        {
                            username: 'Owner',
                            role: 'owner',
                            salt: oldVault.salt,
                            hash: oldVault.hash,
                            iterations: oldVault.iterations || ITERATIONS,
                            algo: oldVault.algo || DIGEST,
                            createdAt: oldVault.createdAt || new Date().toISOString(),
                            createdBy: 'system'
                        }
                    ]
                };
                fs.writeFileSync(usersVaultPath, JSON.stringify(migrated, null, 2), 'utf8');
                return migrated;
            }
        } catch {}
    }

    return { version: 2, users: [] };
}

function saveVault(data) {
    ensureDir();
    fs.writeFileSync(usersVaultPath, JSON.stringify(data, null, 2), 'utf8');
}

function hashPassword(password, salt) {
    return crypto.pbkdf2Sync(password, salt, ITERATIONS, KEY_LENGTH, DIGEST).toString('hex');
}

function isFirstRun() {
    const vault = loadVault();
    return !vault.users || vault.users.length === 0;
}

function setupOwner(username, password) {
    const cleanUser = (username || 'Owner').trim();
    if (!password || typeof password !== 'string' || password.length < 4) {
        throw new Error('La password deve contenere almeno 4 caratteri.');
    }
    if (!cleanUser) {
        throw new Error('Inserisci un nome utente valido per il Proprietario.');
    }

    const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
    const hash = hashPassword(password, salt);

    const vault = {
        version: 2,
        users: [
            {
                username: cleanUser,
                role: 'owner',
                salt,
                hash,
                iterations: ITERATIONS,
                algo: DIGEST,
                createdAt: new Date().toISOString(),
                createdBy: 'setup'
            }
        ]
    };

    saveVault(vault);
    startSession({ username: cleanUser, role: 'owner' });
    return { success: true, user: { username: cleanUser, role: 'owner' } };
}

function verifyUserPassword(user, password) {
    if (!user || !password) return false;
    const inputHash = crypto.pbkdf2Sync(
        password,
        user.salt,
        user.iterations || ITERATIONS,
        KEY_LENGTH,
        user.algo || DIGEST
    );
    const storedHash = Buffer.from(user.hash, 'hex');
    if (inputHash.length !== storedHash.length) return false;
    return crypto.timingSafeEqual(inputHash, storedHash);
}

function login(username, password) {
    if (!username || !password) {
        return { success: false, error: 'Inserisci username e password.' };
    }

    const vault = loadVault();
    const user = vault.users.find(u => u.username.toLowerCase() === username.trim().toLowerCase());
    if (!user) {
        return { success: false, error: 'Utente non trovato o credenziali errate.' };
    }

    if (!verifyUserPassword(user, password)) {
        return { success: false, error: 'Password errata.' };
    }

    startSession({ username: user.username, role: user.role });
    return {
        success: true,
        user: { username: user.username, role: user.role }
    };
}

function startSession(userData) {
    currentSession = {
        username: userData.username,
        role: userData.role,
        loginAt: Date.now()
    };
    lastActivityTimestamp = Date.now();
}

function endSession() {
    currentSession = null;
    lastActivityTimestamp = 0;
}

function hasSession() {
    if (!currentSession) return false;
    if (Date.now() - lastActivityTimestamp > SESSION_TIMEOUT_MS) {
        endSession();
        return false;
    }
    return true;
}

function getCurrentUser() {
    if (!hasSession()) return null;
    return {
        username: currentSession.username,
        role: currentSession.role
    };
}

function touchSession() {
    if (currentSession) {
        lastActivityTimestamp = Date.now();
    }
}

// ---- Gestione Staff (RBAC) ----

function listStaff() {
    if (!hasSession()) {
        throw new Error('Sessione non valida o scaduta.');
    }
    const requesterRole = currentSession.role;
    if (requesterRole !== 'owner' && requesterRole !== 'admin') {
        throw new Error('Accesso negato: solo Owner e Administrator possono visualizzare lo staff.');
    }

    const vault = loadVault();
    return vault.users.map(u => ({
        username: u.username,
        role: u.role,
        createdAt: u.createdAt,
        createdBy: u.createdBy || 'sconosciuto'
    }));
}

function addStaff(newUsername, newPassword, newRole) {
    if (!hasSession()) {
        throw new Error('Sessione non valida o scaduta.');
    }
    const requester = currentSession;
    const cleanUser = (newUsername || '').trim();
    const role = (newRole || '').toLowerCase().trim();

    if (!cleanUser || cleanUser.length < 2) {
        throw new Error('Il nome utente deve contenere almeno 2 caratteri.');
    }
    if (!newPassword || newPassword.length < 4) {
        throw new Error('La password temporanea deve contenere almeno 4 caratteri.');
    }
    if (!VALID_ROLES.includes(role)) {
        throw new Error('Ruolo non valido. Ruoli consentiti: Administrator, Moderator, Helper.');
    }

    // Regole di gerarchia per la creazione
    if (requester.role === 'owner') {
        // Owner può creare tutto tranne duplicare owner se non desiderato (consentito admin, moderator, helper)
        if (role === 'owner') {
            throw new Error('Non puoi creare un altro account Owner.');
        }
    } else if (requester.role === 'admin') {
        // Admin può creare SOLO moderator o helper
        if (role === 'owner' || role === 'admin') {
            throw new Error('Un Administrator può creare solo ruoli Moderator o Helper.');
        }
    } else {
        throw new Error('Non hai i permessi per aggiungere membri dello staff.');
    }

    const vault = loadVault();
    const existing = vault.users.find(u => u.username.toLowerCase() === cleanUser.toLowerCase());
    if (existing) {
        throw new Error(`L'utente "${cleanUser}" esiste già.`);
    }

    const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
    const hash = hashPassword(newPassword, salt);

    vault.users.push({
        username: cleanUser,
        role,
        salt,
        hash,
        iterations: ITERATIONS,
        algo: DIGEST,
        createdAt: new Date().toISOString(),
        createdBy: requester.username
    });

    saveVault(vault);
    return {
        success: true,
        user: { username: cleanUser, role }
    };
}

function removeStaff(targetUsername) {
    if (!hasSession()) {
        throw new Error('Sessione non valida o scaduta.');
    }
    const requester = currentSession;
    const cleanTarget = (targetUsername || '').trim().toLowerCase();

    const vault = loadVault();
    const targetUser = vault.users.find(u => u.username.toLowerCase() === cleanTarget);
    if (!targetUser) {
        throw new Error(`Utente "${targetUsername}" non trovato.`);
    }

    if (targetUser.role === 'owner') {
        throw new Error('Non è possibile eliminare l\'account Owner.');
    }

    if (requester.username.toLowerCase() === cleanTarget) {
        throw new Error('Non puoi eliminare il tuo stesso account.');
    }

    // Gerarchia eliminazione
    if (requester.role === 'admin') {
        if (targetUser.role === 'admin') {
            throw new Error('Un Administrator non può eliminare un altro Administrator.');
        }
    } else if (requester.role !== 'owner') {
        throw new Error('Non hai i permessi per rimuovere membri dello staff.');
    }

    vault.users = vault.users.filter(u => u.username.toLowerCase() !== cleanTarget);
    saveVault(vault);
    return { success: true, removed: targetUsername };
}

module.exports = {
    isFirstRun,
    setupOwner,
    login,
    startSession,
    endSession,
    hasSession,
    getCurrentUser,
    touchSession,
    listStaff,
    addStaff,
    removeStaff,
    VALID_ROLES
};

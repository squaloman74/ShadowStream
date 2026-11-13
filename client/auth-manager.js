'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ITERATIONS = 310_000;
const KEY_LENGTH = 64;
const DIGEST = 'sha512';
const SALT_BYTES = 32;
const SESSION_TIMEOUT_MS = 30 * 60 * 1000; // 30 minuti di inattività

const vaultDir = path.join(process.env.APPDATA || require('os').homedir(), 'ShadowStream', 'security');
const usersVaultPath = path.join(vaultDir, 'users.vault');
const rememberedSessionPath = path.join(vaultDir, 'session.auth');
const legacyVaultPath = path.join(vaultDir, 'vault.auth');

const VALID_ROLES = ['owner', 'admin', 'moderator', 'helper'];

let currentSession = null; // { username, role, loginAt }
let lastActivityTimestamp = 0;

function ensureDir() {
    fs.mkdirSync(vaultDir, { recursive: true });
}

function generateRecoveryKey() {
    const raw = crypto.randomBytes(16).toString('hex').toUpperCase();
    return `SENTINEL-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

function loadVault() {
    ensureDir();
    let data = { version: 3, users: [], recoveryHash: null, recoverySalt: null };
    if (fs.existsSync(usersVaultPath)) {
        try {
            const raw = fs.readFileSync(usersVaultPath, 'utf8');
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed.users)) data = parsed;
        } catch (e) {
            console.error('[Auth] Errore lettura users.vault:', e.message);
        }
    } else if (fs.existsSync(legacyVaultPath)) {
        try {
            const oldVault = JSON.parse(fs.readFileSync(legacyVaultPath, 'utf8'));
            if (oldVault.hash && oldVault.salt) {
                data = {
                    version: 3,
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
                    ],
                    recoveryHash: null,
                    recoverySalt: null
                };
            }
        } catch {}
    }

    // Se esiste l'Owner ma manca la Recovery Key, la generiamo e salviamo
    if (data.users && data.users.some(u => u.role === 'owner') && !data.recoveryHash) {
        const key = generateRecoveryKey();
        const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
        data.recoverySalt = salt;
        data.recoveryHash = hashPassword(key, salt);
        data._initialRecoveryKey = key; // temporaneo per la visualizzazione iniziale
        saveVault(data);
    }

    return data;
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

    const recoveryKey = generateRecoveryKey();
    const recoverySalt = crypto.randomBytes(SALT_BYTES).toString('hex');
    const recoveryHash = hashPassword(recoveryKey, recoverySalt);

    const vault = {
        version: 3,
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
        ],
        recoverySalt,
        recoveryHash
    };

    saveVault(vault);
    startSession({ username: cleanUser, role: 'owner' });
    return {
        success: true,
        user: { username: cleanUser, role: 'owner' },
        recoveryKey
    };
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

function login(username, password, rememberMe = false) {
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

    if (rememberMe) {
        saveRememberedSession(user.username, user.role);
    } else {
        clearRememberedSession();
    }

    return {
        success: true,
        user: { username: user.username, role: user.role }
    };
}

// ---- Salvataggio credenziali locali ("Ricordami su questo PC") ----
function saveRememberedSession(username, role) {
    try {
        ensureDir();
        const payload = JSON.stringify({
            username,
            role,
            savedAt: Date.now()
        });
        fs.writeFileSync(rememberedSessionPath, payload, 'utf8');
    } catch (e) {
        console.error('[Auth] Impossibile salvare sessione ricordata:', e.message);
    }
}

function getRememberedSession() {
    try {
        if (!fs.existsSync(rememberedSessionPath)) return null;
        const data = JSON.parse(fs.readFileSync(rememberedSessionPath, 'utf8'));
        if (data && data.username && data.role) return data;
    } catch {}
    return null;
}

function clearRememberedSession() {
    try {
        if (fs.existsSync(rememberedSessionPath)) {
            fs.unlinkSync(rememberedSessionPath);
        }
    } catch {}
}

// ---- Recupero e Reset Credenziali con Master Recovery Key ----
function resetOwnerWithRecoveryKey(recoveryKey, newUsername, newPassword) {
    const cleanKey = (recoveryKey || '').trim().toUpperCase();
    const cleanUser = (newUsername || 'Owner').trim();

    if (!cleanKey) {
        return { success: false, error: 'Inserisci la Master Recovery Key di emergenza.' };
    }
    if (!cleanUser || cleanUser.length < 2) {
        return { success: false, error: 'Il nuovo nome utente deve avere almeno 2 caratteri.' };
    }
    if (!newPassword || newPassword.length < 4) {
        return { success: false, error: 'La nuova password deve contenere almeno 4 caratteri.' };
    }

    const vault = loadVault();
    if (!vault.recoveryHash || !vault.recoverySalt) {
        return { success: false, error: 'Nessuna Master Recovery Key configurata nel sistema.' };
    }

    const inputHash = crypto.pbkdf2Sync(cleanKey, vault.recoverySalt, ITERATIONS, KEY_LENGTH, DIGEST);
    const storedHash = Buffer.from(vault.recoveryHash, 'hex');

    if (inputHash.length !== storedHash.length || !crypto.timingSafeEqual(inputHash, storedHash)) {
        return { success: false, error: 'Master Recovery Key NON valida o errata.' };
    }

    // Key valida! Troviamo o ricreiamo l'account Owner
    let owner = vault.users.find(u => u.role === 'owner');
    const newSalt = crypto.randomBytes(SALT_BYTES).toString('hex');
    const newHash = hashPassword(newPassword, newSalt);

    if (owner) {
        owner.username = cleanUser;
        owner.salt = newSalt;
        owner.hash = newHash;
        owner.updatedAt = new Date().toISOString();
    } else {
        vault.users.unshift({
            username: cleanUser,
            role: 'owner',
            salt: newSalt,
            hash: newHash,
            iterations: ITERATIONS,
            algo: DIGEST,
            createdAt: new Date().toISOString(),
            createdBy: 'recovery'
        });
    }

    // Genera una nuova Recovery Key per il futuro
    const newRecoveryKey = generateRecoveryKey();
    const newRecoverySalt = crypto.randomBytes(SALT_BYTES).toString('hex');
    vault.recoverySalt = newRecoverySalt;
    vault.recoveryHash = hashPassword(newRecoveryKey, newRecoverySalt);

    saveVault(vault);
    clearRememberedSession();

    return {
        success: true,
        message: 'Credenziali Proprietario (Owner) ripristinate con successo!',
        user: { username: cleanUser, role: 'owner' },
        newRecoveryKey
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
    clearRememberedSession();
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

    if (requester.role === 'owner') {
        if (role === 'owner') {
            throw new Error('Non puoi creare un altro account Owner.');
        }
    } else if (requester.role === 'admin') {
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

function getRecoveryKeyInfo() {
    if (!hasSession() || currentSession.role !== 'owner') {
        return null;
    }
    const vault = loadVault();
    return {
        hasRecoveryKey: !!vault.recoveryHash,
        initialRecoveryKey: vault._initialRecoveryKey || null
    };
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
    saveRememberedSession,
    getRememberedSession,
    clearRememberedSession,
    resetOwnerWithRecoveryKey,
    getRecoveryKeyInfo,
    listStaff,
    addStaff,
    removeStaff,
    VALID_ROLES
};

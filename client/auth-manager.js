'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const EventEmitter = require('node:events');

const authEvents = new EventEmitter();

const ITERATIONS = 310_000;
const KEY_LENGTH = 64;
const DIGEST = 'sha512';
const SALT_BYTES = 32;
const SESSION_TIMEOUT_MS = 30 * 60 * 1000; // 30 minuti di inattività

const vaultDir = path.join(process.env.APPDATA || require('os').homedir(), 'ShadowStream', 'security');
const usersVaultPath = path.join(vaultDir, 'users.vault');
const rememberedSessionPath = path.join(vaultDir, 'session.auth');
const revocationsPath = path.join(vaultDir, 'revocations.json');

const VALID_ROLES = ['owner', 'admin', 'moderator', 'helper'];

let currentSession = null; // { username, role, loginAt }
let lastActivityTimestamp = 0;

function ensureDir() {
    fs.mkdirSync(vaultDir, { recursive: true });
}

function loadRevocations() {
    ensureDir();
    if (fs.existsSync(revocationsPath)) {
        try {
            const raw = fs.readFileSync(revocationsPath, 'utf8');
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed.revokedUsers)) return parsed;
        } catch (e) {
            console.error('[Auth] Errore lettura revocations.json:', e.message);
        }
    }
    return { revokedUsers: [] };
}

function saveRevocations(data) {
    ensureDir();
    fs.writeFileSync(revocationsPath, JSON.stringify(data, null, 2), 'utf8');
}

function recordRevocation(username) {
    if (!username) return;
    const clean = String(username).toLowerCase().trim();
    const data = loadRevocations();
    if (!data.revokedUsers.some(u => u.username === clean)) {
        data.revokedUsers.push({ username: clean, revokedAt: new Date().toISOString() });
        saveRevocations(data);
    }
}

function isRevoked(username) {
    if (!username) return true;
    const clean = String(username).toLowerCase().trim();
    const data = loadRevocations();
    return data.revokedUsers.some(u => u.username === clean);
}

function clearRevocation(username) {
    if (!username) return;
    const clean = String(username).toLowerCase().trim();
    const data = loadRevocations();
    const filtered = data.revokedUsers.filter(u => u.username !== clean);
    if (filtered.length !== data.revokedUsers.length) {
        saveRevocations({ revokedUsers: filtered });
    }
}

function loadVault() {
    ensureDir();
    if (fs.existsSync(usersVaultPath)) {
        try {
            const raw = fs.readFileSync(usersVaultPath, 'utf8');
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed.users)) return parsed;
        } catch (e) {
            console.error('[Auth] Errore lettura users.vault:', e.message);
        }
    }
    return { version: 3, users: [] };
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

/**
 * Setup iniziale dell'Owner con Email di recupero, Username e Password
 */
function setupOwner(username, password, email) {
    const cleanUser = (username || 'Owner').trim();
    const cleanEmail = (email || '').trim().toLowerCase();

    if (!password || typeof password !== 'string' || password.length < 4) {
        throw new Error('La password deve contenere almeno 4 caratteri.');
    }
    if (!cleanUser) {
        throw new Error('Inserisci un nome utente valido per il Proprietario.');
    }
    if (!cleanEmail || !cleanEmail.includes('@') || !cleanEmail.includes('.')) {
        throw new Error('Inserisci un indirizzo email valido per il recupero dell\'account.');
    }

    const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
    const hash = hashPassword(password, salt);

    const vault = {
        version: 3,
        ownerEmail: cleanEmail,
        users: [
            {
                username: cleanUser,
                email: cleanEmail,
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
    return {
        success: true,
        user: { username: cleanUser, role: 'owner', email: cleanEmail }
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

    const clean = username.trim().toLowerCase();
    if (isRevoked(clean)) {
        return { success: false, error: 'Accesso negato: Questo account Staff è stato revocato dall’Amministratore.' };
    }

    const vault = loadVault();
    const user = vault.users.find(u => u.username.toLowerCase() === clean);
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

/**
 * Recupero e Reimpostazione Password tramite Email Registrata
 */
// Cache OTP in memoria per il recupero password via email: { email: { code, expiresAt, username } }
const otpCache = new Map();

/**
 * Richiede invio codice OTP via email per reimpostare la password
 */
function requestPasswordResetOtp(email) {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
        return { success: false, error: 'Inserisci un indirizzo email valido.' };
    }

    const vault = loadVault();
    const owner = vault.users.find(u => u.role === 'owner');
    if (!owner) {
        return { success: false, error: 'Nessun account Proprietario registrato su questo sistema.' };
    }

    const registeredEmail = (owner.email || vault.ownerEmail || '').trim().toLowerCase();
    if (cleanEmail !== registeredEmail) {
        return { success: false, error: 'L\'email inserita non corrisponde a quella registrata per l\'Owner.' };
    }

    // Genera codice a 6 cifre
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = Date.now() + 10 * 60 * 1000; // valido 10 minuti

    otpCache.set(cleanEmail, { code, expiresAt, username: owner.username });

    return {
        success: true,
        code,
        email: cleanEmail,
        username: owner.username
    };
}

/**
 * Verifica il codice OTP e reimposta la password dell'Owner
 */
function verifyOtpAndResetPassword(email, otpCode, newPassword) {
    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanCode = (otpCode || '').trim();

    if (!cleanEmail || !cleanCode) {
        return { success: false, error: 'Email e codice di verifica sono richiesti.' };
    }
    if (!newPassword || newPassword.length < 4) {
        return { success: false, error: 'La nuova password deve contenere almeno 4 caratteri.' };
    }

    const cached = otpCache.get(cleanEmail);
    if (!cached) {
        return { success: false, error: 'Nessun codice richiesto per questa email o codice scaduto. Richiedine uno nuovo.' };
    }

    if (Date.now() > cached.expiresAt) {
        otpCache.delete(cleanEmail);
        return { success: false, error: 'Il codice di verifica Ã¨ scaduto (validitÃ  10 minuti). Richiedine uno nuovo.' };
    }

    if (cached.code !== cleanCode) {
        return { success: false, error: 'Codice di verifica non corretto. Ricontrolla l\'email ricevuta.' };
    }

    // Codice valido! Aggiorna la password nel vault
    const vault = loadVault();
    const owner = vault.users.find(u => u.role === 'owner');
    if (!owner) {
        return { success: false, error: 'Account Proprietario non trovato.' };
    }

    const newSalt = crypto.randomBytes(SALT_BYTES).toString('hex');
    const newHash = hashPassword(newPassword, newSalt);

    owner.salt = newSalt;
    owner.hash = newHash;
    owner.updatedAt = new Date().toISOString();

    saveVault(vault);
    clearRememberedSession();
    otpCache.delete(cleanEmail);

    return {
        success: true,
        message: 'Password Proprietario reimpostata con successo! Ora puoi accedere.',
        username: owner.username,
        email: cleanEmail
    };
}

function resetOwnerWithEmail(email, newPassword) {
    return verifyOtpAndResetPassword(email, '', newPassword);
}

/**
 * Reset completo del vault per ripartire da nuovo utente
 */
function resetToFirstRun() {
    ensureDir();
    const vault = { version: 3, users: [] };
    saveVault(vault);
    clearRememberedSession();
    endSession();
    return { success: true };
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
    if (currentSession.role !== 'owner' && isRevoked(currentSession.username)) {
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
        email: u.email || '',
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
            throw new Error('Un Administrator puÃ² creare solo ruoli Moderator o Helper.');
        }
    } else {
        throw new Error('Non hai i permessi per aggiungere membri dello staff.');
    }

    const vault = loadVault();
    const existing = vault.users.find(u => u.username.toLowerCase() === cleanUser.toLowerCase());
    if (existing) {
        throw new Error(`L'utente "${cleanUser}" esiste giÃ .`);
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
    clearRevocation(cleanUser);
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
        throw new Error('Non Ã¨ possibile eliminare l\'account Owner.');
    }

    if (requester.username.toLowerCase() === cleanTarget) {
        throw new Error('Non puoi eliminare il tuo stesso account.');
    }

    if (requester.role === 'admin') {
        if (targetUser.role === 'admin') {
            throw new Error('Un Administrator non puÃ² eliminare un altro Administrator.');
        }
    } else if (requester.role !== 'owner') {
        throw new Error('Non hai i permessi per rimuovere membri dello staff.');
    }

    vault.users = vault.users.filter(u => u.username.toLowerCase() !== cleanTarget);
    saveVault(vault);

    // Registra la revoca e notifica il Kill-Switch istantaneo
    recordRevocation(cleanTarget);
    authEvents.emit('staff-revoked', { username: cleanTarget, timestamp: Date.now() });

    return { success: true, removed: targetUsername };
}

module.exports = {
    authEvents,
    isRevoked,
    recordRevocation,
    clearRevocation,
    loadRevocations,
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
    resetOwnerWithEmail,
    requestPasswordResetOtp,
    verifyOtpAndResetPassword,
    resetToFirstRun,
    listStaff,
    addStaff,
    removeStaff,
    VALID_ROLES
};

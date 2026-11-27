const { app, BrowserWindow, dialog, ipcMain, Menu } = require('electron');
const { autoUpdater } = require('electron-updater');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { getStaffToken } = require('./staff-authorization');
const { notifyDiscordEvent } = require('./discord-notifier');
const { getUpdateErrorMessage } = require('./update-errors');
const authManager = require('./auth-manager');
const configManager = require('./config-manager');
const txadminService = require('./txadmin-service');

const hasProHtml = fs.existsSync(path.join(__dirname, 'index-pro.html'));
const hasPremiumHtml = fs.existsSync(path.join(__dirname, 'index-premium.html'));
const IS_PRO = process.env.SENTINEL_EDITION === 'pro' || process.env.SENTINEL_EDITION === 'staff' || (hasProHtml && !hasPremiumHtml);
const EDITION_NAME = IS_PRO ? 'Sentinel Core Pro' : 'Sentinel Core Premium';
const emailService = !IS_PRO ? require('./mail-service') : null;

const electronDataDir = path.join(app.getPath('appData'), 'SentinelCore');
fs.mkdirSync(electronDataDir, { recursive: true });
app.setPath('userData', electronDataDir);
app.setPath('sessionData', path.join(electronDataDir, 'session'));

let backendOrigin = `http://127.0.0.1:${process.env.SHADOWSTREAM_SECURITY_PORT || 3000}`;
let banUrl = `${backendOrigin}/api/ban`;
let bansUrl = `${backendOrigin}/api/bans`;
let unbanUrl = `${backendOrigin}/api/unban`;
let statusUrl = `${backendOrigin}/api/status`;
let logsUrl = `${backendOrigin}/api/logs?limit=100`;
let securityBackend = null;
let backendShutdownStarted = false;
let mainWindow = null;
let updateCheckPromise = null;
let updateDownloaded = false;
let updateStatus = { state: 'idle', version: app.getVersion() };
let userInitiatedUpdateCheck = false;

function setBackendPort(port) {
    backendOrigin = `http://127.0.0.1:${port}`;
    banUrl = `${backendOrigin}/api/ban`;
    bansUrl = `${backendOrigin}/api/bans`;
    unbanUrl = `${backendOrigin}/api/unban`;
    statusUrl = `${backendOrigin}/api/status`;
    logsUrl = `${backendOrigin}/api/logs?limit=100`;
}

function sendUpdateStatus(status) {
    updateStatus = { currentVersion: app.getVersion(), ...status };
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('updates:status', updateStatus);
    }
}

function configureAutoUpdater() {
    if (!app.isPackaged) {
        sendUpdateStatus({ state: 'unsupported', version: app.getVersion() });
        return;
    }

    // Forza URL aggiornamenti a Codeberg latest (override app-update.yml)
    autoUpdater.setFeedURL({
        provider: 'generic',
        url: 'https://codeberg.org/thesqualoman1974/Sentinel_core/releases/download/latest/',
        channel: 'beta'
    });


    autoUpdater.allowPrerelease = true;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = false;

    autoUpdater.on('checking-for-update', () => {
        sendUpdateStatus({ state: 'checking', version: app.getVersion() });
    });
    autoUpdater.on('update-available', info => {
        sendUpdateStatus({ state: 'available', version: info.version });
    });
    autoUpdater.on('update-not-available', () => {
        sendUpdateStatus({ state: 'up-to-date', version: app.getVersion() });
    });
    autoUpdater.on('download-progress', progress => {
        sendUpdateStatus({
            state: 'downloading',
            version: updateStatus.version,
            percent: Math.round(progress.percent)
        });
    });
    autoUpdater.on('update-downloaded', info => {
        updateDownloaded = true;
        sendUpdateStatus({ state: 'downloaded', version: info.version });
    });
    autoUpdater.on('error', error => {
        const statusCode = Number(error?.statusCode ?? error?.response?.statusCode ?? error?.response?.status);
        console.error('Aggiornamento Sentinel Core non riuscito.', Number.isInteger(statusCode) ? `HTTP ${statusCode}` : 'Errore di rete o feed.');
        sendUpdateStatus({ state: 'error', message: getUpdateErrorMessage(error) });
    });
}

function checkForUpdates() {
    if (!app.isPackaged) {
        sendUpdateStatus({ state: 'unsupported', version: app.getVersion() });
        return Promise.resolve(false);
    }
    if (updateCheckPromise) return updateCheckPromise;

    updateCheckPromise = autoUpdater.checkForUpdates()
        .then(() => true)
        .catch(error => {
            const statusCode = Number(error?.statusCode ?? error?.response?.statusCode ?? error?.response?.status);
            console.error('Controllo aggiornamenti Sentinel Core non riuscito.', Number.isInteger(statusCode) ? `HTTP ${statusCode}` : 'Errore di rete o feed.');
            sendUpdateStatus({ state: 'error', message: getUpdateErrorMessage(error) });
            return false;
        })
        .finally(() => {
            updateCheckPromise = null;
        });
    return updateCheckPromise;
}

async function installDownloadedUpdate() {
    if (!updateDownloaded) return false;

    sendUpdateStatus({ state: 'installing', version: updateStatus.version });
    if (securityBackend) {
        await securityBackend.shutdown();
        securityBackend = null;
        backendShutdownStarted = true;
    }
    autoUpdater.quitAndInstall(true, true);
    return true;
}

function findAvailablePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(error => error ? reject(error) : resolve(port));
        });
    });
}

async function startBundledBackend() {
    if (!app.isPackaged) return;

    const port = await findAvailablePort();
    const backendDataDir = path.join(app.getPath('appData'), 'ShadowStream', 'security');
    fs.mkdirSync(backendDataDir, { recursive: true });
    process.env.PORT = String(port);
    process.env.SHADOWSTREAM_DATA_DIR = backendDataDir;
    process.env.SHADOWSTREAM_TEST_MODE = '0';
    setBackendPort(port);

    const backendEntryPoint = path.join(process.resourcesPath, 'security', 'index.js');
    const { start } = require(backendEntryPoint);
    securityBackend = await start();
}

function staffAuthorization() {
    const token = getStaffToken();
    return token ? { Authorization: `Bearer ${token}` } : null;
}

async function readBackendResponse(response) {
    let result;
    try {
        result = await response.json();
    } catch {
        return { success: false, error: 'Il backend ha restituito una risposta non valida.' };
    }
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
        return { success: false, error: 'Il backend ha restituito una risposta non valida.' };
    }

    if (!response.ok) {
        return { ...result, success: false };
    }
    return result;
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1100,
        height: 820,
        minWidth: 760,
        minHeight: 640,
        title: `${EDITION_NAME} ${app.getVersion()}`,
        backgroundColor: '#111111',
        icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
        autoHideMenuBar: true,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false
        }
    });

    mainWindow.webContents.on('context-menu', (event, params) => {
        if (!params.isEditable && !params.selectionText) return;

        const editMenu = Menu.buildFromTemplate([
            { role: 'cut', enabled: params.editFlags.canCut },
            { role: 'copy', enabled: params.editFlags.canCopy },
            { role: 'paste', enabled: params.editFlags.canPaste },
            { type: 'separator' },
            { role: 'selectAll', enabled: params.editFlags.canSelectAll }
        ]);
        editMenu.popup({ window: mainWindow });
    });

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
    const htmlFile = IS_PRO ? 'index-pro.html' : 'index-premium.html';
    mainWindow.loadFile(path.join(__dirname, htmlFile));
    startSessionGuard();
    // Controllo aggiornamenti NON automatico â€” l'utente clicca "Controlla di nuovo"
    // mainWindow.webContents.once('did-finish-load', () => { void checkForUpdates(); });
}

app.whenReady().then(async () => {
    configureAutoUpdater();
    try {
        await startBundledBackend();
    } catch (error) {
        console.error('Avvio del backend Sentinel Core non riuscito:', error);
        await dialog.showMessageBox({
            type: 'error',
            title: 'Sentinel Core',
            message: 'Impossibile avviare il backend di sicurezza.',
            detail: error.message
        });
        app.quit();
        return;
    }

    Menu.setApplicationMenu(Menu.buildFromTemplate([
        {
            label: 'Modifica',
            submenu: [
                { role: 'undo' },
                { role: 'redo' },
                { type: 'separator' },
                { role: 'cut' },
                { role: 'copy' },
                { role: 'paste' },
                { type: 'separator' },
                { role: 'selectAll' }
            ]
        }
    ]));
    createWindow();
    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', event => {
    if (!securityBackend || backendShutdownStarted) return;
    event.preventDefault();
    backendShutdownStarted = true;
    securityBackend.shutdown()
        .catch(error => console.error('Arresto del backend Sentinel Core non riuscito:', error))
        .finally(() => app.quit());
});

ipcMain.handle('updates:get-status', () => updateStatus);
ipcMain.handle('updates:check', () => checkForUpdates());
ipcMain.handle('updates:install', () => installDownloadedUpdate());

// --- Session Guard & Real-Time Kill-Switch (Sentinel Core Pro) ---
let sessionGuardTimer = null;
function startSessionGuard() {
    if (!IS_PRO || sessionGuardTimer) return;

    // Ascolto push evento revoca istantanea
    authManager.authEvents.on('staff-revoked', ({ username }) => {
        const currentUser = authManager.getCurrentUser();
        if (currentUser && currentUser.username.toLowerCase() === username.toLowerCase()) {
            console.warn(`[KILL-SWITCH] Account ${username} revocato. Disconnessione immediata.`);
            authManager.endSession();
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('auth:forced-logout', {
                    reason: 'revoked',
                    message: '⚠️ ACCESSO REVOCATO: Il tuo account Staff è stato revocato dall’Amministratore.'
                });
            }
        }
    });

    let networkFailures = 0;
    sessionGuardTimer = setInterval(async () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        const currentUser = authManager.getCurrentUser();
        if (!currentUser) return;

        // 1. Controllo revoca account
        if (authManager.isRevoked(currentUser.username)) {
            console.warn(`[KILL-SWITCH] Rilevata revoca per ${currentUser.username}. Chiusura forzata.`);
            authManager.endSession();
            mainWindow.webContents.send('auth:forced-logout', {
                reason: 'revoked',
                message: '⚠️ ACCESSO REVOCATO: Il tuo account Staff è stato revocato dall’Amministratore.'
            });
            return;
        }

        // 2. Controllo online-only fail-closed (heartbeat continuo)
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 2000);
            const res = await fetch(statusUrl, { signal: controller.signal });
            clearTimeout(timeoutId);
            if (res.ok) {
                networkFailures = 0;
            } else {
                networkFailures++;
            }
        } catch {
            networkFailures++;
        }

        if (networkFailures >= 3) {
            console.warn(`[FAIL-CLOSED] Connettività con il backend interrotta per Sentinel Core Pro.`);
            authManager.endSession();
            mainWindow.webContents.send('auth:forced-logout', {
                reason: 'offline',
                message: '⚠️ CONNESSIONE PERSA: Sentinel Core Pro richiede connessione attiva al server. Sessione terminata (Fail-Closed).'
            });
            networkFailures = 0;
        }
    }, 2500);
}

// --- Canali IPC Comuni (Staff & Owner) ---
ipcMain.handle('auth:login', async (_event, { username, password, rememberMe }) => {
    if (IS_PRO) {
        // Controllo online-only fail-closed prima del login
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 2000);
            const statusResp = await fetch(statusUrl, { signal: controller.signal });
            clearTimeout(timeoutId);
            if (!statusResp.ok) {
                return {
                    success: false,
                    error: '[MODALITÀ BLOCCO] Impossibile contattare il server di sicurezza. Sentinel Core Pro richiede una connessione attiva.'
                };
            }
        } catch {
            return {
                success: false,
                error: '[MODALITÀ BLOCCO] Server Sentinel offline o non raggiungibile. Sentinel Core Pro richiede una connessione online attiva per accedere.'
            };
        }
    }
    return authManager.login(username, password, rememberMe);
});
ipcMain.handle('auth:logout', () => {
    authManager.endSession();
    return { success: true };
});
ipcMain.handle('auth:check-session', () => authManager.hasSession());
ipcMain.handle('auth:get-current-user', () => authManager.getCurrentUser());
ipcMain.handle('auth:touch', () => { authManager.touchSession(); return true; });
ipcMain.handle('auth:get-remembered', () => authManager.getRememberedSession());

// --- Canali IPC Amministrativi (ESCLUSIVI OWNER EDITION) ---
if (!IS_PRO) {
    ipcMain.handle('auth:is-first-run', () => authManager.isFirstRun());
    ipcMain.handle('auth:setup-owner', async (_event, { username, password, email }) => {
        try {
            const result = authManager.setupOwner(username, password, email);
            if (result && result.success && emailService) {
                // Spedisci email reale di conferma all'indirizzo registrato (in background)
                emailService.sendRegistrationConfirmation(email, username, password).catch(err => {
                    console.error('[Main] Errore invio email conferma registrazione:', err);
                });
            }
            return result;
        } catch (err) {
            return { success: false, error: err.message };
        }
    });
    ipcMain.handle('auth:request-reset-otp', async (_event, { email }) => {
        try {
            const res = authManager.requestPasswordResetOtp(email);
            if (!res.success) return res;

            if (!emailService) {
                return { success: false, error: 'Servizio email non disponibile.' };
            }

            // Invia codice OTP tramite email reale
            const mailRes = await emailService.sendPasswordResetCode(res.email, res.code, res.username);
            if (!mailRes.success) {
                return { success: false, error: 'Impossibile inviare l\'email con il codice: ' + mailRes.error };
            }

            return {
                success: true,
                message: 'Codice di verifica a 6 cifre inviato a ' + res.email + '. Controlla la tua casella di posta.'
            };
        } catch (err) {
            return { success: false, error: err.message };
        }
    });

    ipcMain.handle('auth:verify-otp-and-reset', async (_event, { email, code, newPassword }) => {
        try {
            const res = authManager.verifyOtpAndResetPassword(email, code, newPassword);
            if (res.success && emailService) {
                // Invia notifica di avvenuta modifica
                emailService.sendPasswordChangedNotification(res.email, res.username).catch(() => {});
            }
            return res;
        } catch (err) {
            return { success: false, error: err.message };
        }
    });

    ipcMain.handle('auth:reset-with-email', (_event, { email, newPassword }) => {
        return authManager.resetOwnerWithEmail(email, newPassword);
    });
    ipcMain.handle('auth:reset-to-first-run', () => {
        return authManager.resetToFirstRun();
    });
    ipcMain.handle('auth:reset-owner', (_event, { recoveryKey, newUsername, newPassword }) => {
        return authManager.resetOwnerWithRecoveryKey(recoveryKey, newUsername, newPassword);
    });
    ipcMain.handle('auth:get-recovery-info', () => authManager.getRecoveryKeyInfo());

    // --- Gestione Staff (RBAC) ---
    ipcMain.handle('staff:list', () => {
        try {
            return { success: true, staff: authManager.listStaff() };
        } catch (err) {
            return { success: false, error: err.message };
        }
    });
    ipcMain.handle('staff:add', (_event, { username, password, role }) => {
        try {
            return authManager.addStaff(username, password, role);
        } catch (err) {
            return { success: false, error: err.message };
        }
    });
    ipcMain.handle('staff:remove', (_event, targetUsername) => {
        try {
            return authManager.removeStaff(targetUsername);
        } catch (err) {
            return { success: false, error: err.message };
        }
    });

    // --- Configurazione Sentinel ---
    ipcMain.handle('config:load', () => {
        try {
            return { success: true, config: configManager.loadConfig() };
        } catch (err) {
            return { success: false, error: err.message };
        }
    });
    ipcMain.handle('config:save', (_event, config) => {
        const user = authManager.getCurrentUser();
        if (!user || user.role !== 'owner') {
            return { success: false, error: 'Accesso negato: solo l\'Owner / Lead Dev può modificare le configurazioni di sistema e i token.' };
        }
        try {
            configManager.saveConfig(config);
            setTimeout(() => {
                app.relaunch();
                app.quit();
            }, 500);
            return { success: true };
        } catch (err) {
            return { success: false, error: err.message };
        }
    });

    // --- Integrazione txAdmin / FiveM (Amministrazione) ---
    ipcMain.handle('txadmin:test-connection', async (_event, { url, token }) => {
        const user = authManager.getCurrentUser();
        if (!user || user.role !== 'owner') {
            return { success: false, error: 'Accesso negato: solo Owner può testare la connessione txAdmin.' };
        }
        return txadminService.testTxAdminConnection(url, token);
    });
}

ipcMain.handle('txadmin:get-players', async () => {
    const config = configManager.loadConfig();
    if (!config.txadminEnabled || !config.txadminUrl) {
        return { success: false, error: 'txAdmin non abilitato o URL non configurato.' };
    }
    return txadminService.getOnlinePlayers(config.txadminUrl, config.txadminToken);
});

ipcMain.handle('txadmin:get-server-info', async () => {
    const config = configManager.loadConfig();
    if (!config.txadminEnabled || !config.txadminUrl) {
        return { success: false, enabled: false };
    }
    const info = await txadminService.testTxAdminConnection(config.txadminUrl, config.txadminToken);
    return { ...info, enabled: true };
});

ipcMain.handle('get-security-status', async () => {
    try {
        const response = await fetch(statusUrl);
        return await readBackendResponse(response);
    } catch (err) {
        return { success: false, error: 'Impossibile verificare lo stato del backend di sicurezza.' };
    }
});

ipcMain.handle('open-log-file', async () => {
    const { shell } = require('electron');
    const logPath = path.join(process.env.APPDATA || require('os').homedir(), 'ShadowStream', 'security', 'logs', 'shadowstream.log');
    if (fs.existsSync(logPath)) {
        await shell.openPath(logPath);
        return { success: true, path: logPath };
    }
    return { success: false, error: 'File di log non trovato.' };
});

ipcMain.handle('get-security-logs', async () => {
    try {
        const response = await fetch(logsUrl);
        return await readBackendResponse(response);
    } catch (err) {
        return { success: false, error: 'Impossibile leggere i log del backend.' };
    }
});

ipcMain.handle('get-active-bans', async () => {
    try {
        const authorization = staffAuthorization();
        if (!authorization) {
            return { success: false, error: 'Token locale non disponibile. Avvia il backend Sentinel Core.' };
        }
        const response = await fetch(bansUrl, {
            headers: authorization
        });
        return await readBackendResponse(response);
    } catch (error) {
        console.error('Errore durante il caricamento dei ban:', error);
        return { success: false, error: 'Impossibile caricare i ban attivi dal backend.' };
    }
});

ipcMain.handle('run-ban', async (event, request = {}) => {
    const { steamHex, steamName, serverIp, reason, duration } = request || {};
    if (
        typeof steamHex !== 'string' ||
        typeof steamName !== 'string' ||
        typeof serverIp !== 'string' ||
        (reason !== undefined && typeof reason !== 'string')
    ) {
        return { success: false, error: 'Nome Steam, Steam Hex e IP server sono richiesti.' };
    }

    try {
        const authorization = staffAuthorization();
        if (!authorization) {
            return { success: false, error: 'Token locale non disponibile. Avvia il backend Sentinel Core.' };
        }
        const response = await fetch(banUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...authorization
            },
            body: JSON.stringify({ steamHex, steamName, serverIp, reason, duration })
        });
        const result = await readBackendResponse(response);
        if (result.success && result.banned) {
            result.discordNotification = await notifyDiscordEvent({
                action: 'ban',
                steamHex: result.steamHex || steamHex,
                steamName: result.steamName || steamName,
                serverIp,
                reason: result.reason || reason || 'Ban manuale staff',
                duration: result.duration || duration || '2m',
                expiresAt: result.expiresAt || null,
                unbanToken: result.unbanToken,
                occurredAt: new Date().toISOString()
            }, { token: getStaffToken() });

            // [Beta 2.2] Fallback: bot Discord offline - mostra il token di sban nell'UI
            if (!result.discordNotification?.success && result.unbanToken) {
                result.unbanTokenFallback = result.unbanToken;
                if (mainWindow && !mainWindow.isDestroyed()) {
                    dialog.showMessageBox(mainWindow, {
                        type: 'warning',
                        title: 'Token Sban - Bot Discord Offline',
                        message: [
                            'âš ï¸ Bot Discord non raggiungibile.',
                            '',
                            'Token di sblocco per ' + (result.steamName || steamHex) + ':',
                            '',
                            result.unbanToken,
                            '',
                            'Copia questo token e incollalo nel campo "Token di sblocco" per sbannare.'
                        ].join('\n'),
                        buttons: ['Copiato, grazie']
                    }).catch(() => {});
                }
            }
        }
        return result;
    } catch (error) {
        console.error('Errore durante la richiesta di ban:', error);
        return { success: false, error: 'Impossibile connettersi al backend per il ban.' };
    }
});

ipcMain.handle('run-unban', async (event, request = {}) => {
    const { steamHex, steamName, serverIp, reason, unbanToken } = request || {};
    if (typeof steamHex !== 'string') {
        return { success: false, error: 'Steam Hex non valido.' };
    }

    try {
        const authorization = staffAuthorization();
        if (!authorization) {
            return { success: false, error: 'Token locale non disponibile. Avvia il backend Sentinel Core.' };
        }
        const response = await fetch(unbanUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...authorization
            },
            body: JSON.stringify({
                steamHex,
                steamName,
                serverIp,
                reason,
                unbanToken: unbanToken ? String(unbanToken).trim() : undefined
            })
        });
        const result = await readBackendResponse(response);
        if (result.success) {
            result.discordNotification = await notifyDiscordEvent({
                action: 'unban',
                steamHex: result.steamHex || steamHex,
                steamName: result.steamName || steamName || 'Non registrato',
                serverIp: result.serverIp || serverIp || '',
                reason: result.reason || reason || 'Sblocco manuale staff',
                occurredAt: new Date().toISOString()
            }, { token: getStaffToken() });
        }
        return result;
    } catch (error) {
        console.error('Errore durante la richiesta di sblocco:', error);
        return { success: false, error: 'Impossibile connettersi al backend per lo sblocco.' };
    }
});
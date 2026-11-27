'use strict';

const fs = require('node:fs');
const path = require('node:path');

const configDir = path.join(process.env.APPDATA || require('os').homedir(), 'ShadowStream', 'security');
const configPath = path.join(configDir, 'sentinel-config.json');
const envPath = path.join(__dirname, '..', 'security', 'sentinel-core', '.env');

const DEFAULT_CONFIG = {
    botToken: '',
    botName: 'Sentinel Core',
    guildId: '',
    staffChannelId: '',
    banUnbanChannelId: '',
    richiamiBanChannelId: '',
    playerReportChannelId: '',
    txadminEnabled: false,
    txadminUrl: '',
    txadminToken: '',
    smtpUser: '',
    smtpPass: '',
    smtpService: 'gmail'
};

function ensureDir() {
    fs.mkdirSync(configDir, { recursive: true });
}

/**
 * Carica la configurazione da disco. Se non esiste, ritorna i defaults.
 */
function loadConfig() {
    if (!fs.existsSync(configPath)) return { ...DEFAULT_CONFIG };
    try {
        const raw = fs.readFileSync(configPath, 'utf8');
        return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
    } catch {
        return { ...DEFAULT_CONFIG };
    }
}

/**
 * Salva la configurazione su disco e aggiorna il file .env del bot Discord.
 */
function saveConfig(config) {
    ensureDir();
    const merged = { ...DEFAULT_CONFIG, ...config };
    fs.writeFileSync(configPath, JSON.stringify(merged, null, 2), 'utf8');
    syncEnvFile(merged);
    return merged;
}

/**
 * Sovrascrive il file .env di sentinel-core con i valori della configurazione.
 */
function syncEnvFile(config) {
    try {
        const envDir = path.dirname(envPath);
        fs.mkdirSync(envDir, { recursive: true });

        // Leggi il .env esistente per preservare valori non gestiti dalla config
        let existing = {};
        if (fs.existsSync(envPath)) {
            const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
            for (const line of lines) {
                const eq = line.indexOf('=');
                if (eq > 0 && !line.startsWith('#')) {
                    existing[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
                }
            }
        }

        // Sovrascrivi con i valori della config
        if (config.botToken) existing['DISCORD_BOT_TOKEN'] = config.botToken;
        if (config.guildId) existing['GUILD_ID'] = config.guildId;
        if (config.staffChannelId) existing['STAFF_CHANNEL_ID'] = config.staffChannelId;
        if (config.banUnbanChannelId) existing['BAN_UNBAN_CHANNEL_ID'] = config.banUnbanChannelId;
        if (config.richiamiBanChannelId) existing['RICHIAMI_BAN_CHANNEL_ID'] = config.richiamiBanChannelId;
        if (config.playerReportChannelId) existing['PLAYER_REPORT_CHANNEL_ID'] = config.playerReportChannelId;
        if (config.smtpUser) existing['SENTINEL_SMTP_USER'] = config.smtpUser;
        if (config.smtpPass) existing['SENTINEL_SMTP_PASS'] = config.smtpPass;
        if (config.smtpService) existing['SENTINEL_SMTP_SERVICE'] = config.smtpService;

        // Preserva PORT se presente
        if (!existing['PORT']) existing['PORT'] = '3001';

        const envContent = Object.entries(existing)
            .map(([k, v]) => `${k}=${v}`)
            .join('\n') + '\n';

        fs.writeFileSync(envPath, envContent, 'utf8');
    } catch (err) {
        console.error('[Config] Impossibile aggiornare il file .env:', err.message);
    }
}

module.exports = { loadConfig, saveConfig };

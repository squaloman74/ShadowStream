'use strict';

/**
 * Sentinel Core - txAdmin & FiveM Live Integration Service
 * Gestione connessione live a txAdmin / FXServer, recupero lista player e ban selettivo.
 */

async function fetchWithTimeout(url, options = {}, timeoutMs = 4000) {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, { ...options, signal: controller.signal });
        clearTimeout(id);
        return response;
    } catch (err) {
        clearTimeout(id);
        throw err;
    }
}

/**
 * Normalizza l'URL rimuovendo slash finali
 */
function cleanUrl(url) {
    if (!url) return '';
    return String(url).trim().replace(/\/+$/, '');
}

/**
 * Tenta di ricavare il nome del server e lo stato di txAdmin / FXServer
 */
async function testTxAdminConnection(baseUrl, apiToken) {
    const url = cleanUrl(baseUrl);
    if (!url) {
        return { success: false, error: 'URL txAdmin non specificato.' };
    }

    let detectedName = 'Server FiveM';
    let isConnected = false;
    let playerCount = 0;
    let maxClients = 64;

    // Tentativo 1: endpoint info.json su FXServer o txAdmin proxy
    try {
        const infoRes = await fetchWithTimeout(`${url}/info.json`, {}, 3000);
        if (infoRes.ok) {
            const data = await infoRes.json();
            if (data.vars && (data.vars.sv_hostname || data.vars.sv_projectName)) {
                detectedName = data.vars.sv_projectName || data.vars.sv_hostname || detectedName;
            }
            if (data.vars && data.vars.sv_maxClients) {
                maxClients = parseInt(data.vars.sv_maxClients, 10) || maxClients;
            }
            isConnected = true;
        }
    } catch {}

    // Tentativo 2: endpoint dynamic.json
    try {
        const dynRes = await fetchWithTimeout(`${url}/dynamic.json`, {}, 3000);
        if (dynRes.ok) {
            const dynData = await dynRes.json();
            if (dynData.hostname) {
                // Rimuove i codici colore di FiveM (^1, ^2, ecc.)
                detectedName = dynData.hostname.replace(/\^[0-9]/g, '').trim();
            }
            playerCount = dynData.clients !== undefined ? dynData.clients : playerCount;
            if (dynData.sv_maxclients) maxClients = dynData.sv_maxclients;
            isConnected = true;
        }
    } catch {}

    // Tentativo 3: endpoint monitor o status di txAdmin con Token
    try {
        const headers = { 'User-Agent': 'SentinelCore-Agent' };
        if (apiToken) {
            headers['txAdmin-Token'] = apiToken;
            headers['Authorization'] = `Bearer ${apiToken}`;
        }
        const statusRes = await fetchWithTimeout(`${url}/status`, { headers }, 3000);
        if (statusRes.ok) {
            isConnected = true;
            try {
                const sData = await statusRes.json();
                if (sData.server && sData.server.name) detectedName = sData.server.name;
            } catch {}
        }
    } catch {}

    if (!isConnected) {
        return {
            success: false,
            error: `Impossibile raggiungere txAdmin / FXServer all'indirizzo ${url}. Verifica che il server sia avviato e la porta raggiungibile.`
        };
    }

    // Pulisce il nome del server da caratteri strani o tag colore
    const cleanServerName = detectedName.replace(/\^[0-9]/g, '').replace(/[\r\n\t]+/g, ' ').trim() || 'FiveM Server';

    return {
        success: true,
        serverName: cleanServerName,
        playerCount,
        maxClients,
        url
    };
}

/**
 * Recupera la lista in tempo reale dei giocatori connessi
 */
async function getOnlinePlayers(baseUrl, apiToken) {
    const url = cleanUrl(baseUrl);
    if (!url) return { success: false, error: 'URL non configurato.' };

    const playersList = [];

    // Tentativo primario: players.json di FXServer/txAdmin
    try {
        const res = await fetchWithTimeout(`${url}/players.json`, {}, 3500);
        if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data)) {
                for (const p of data) {
                    let steamHex = '';
                    let discordId = '';
                    let license = '';

                    const identifiers = Array.isArray(p.identifiers) ? p.identifiers : [];
                    for (const id of identifiers) {
                        if (typeof id === 'string') {
                            if (id.startsWith('steam:')) {
                                steamHex = id.replace('steam:', '').toLowerCase();
                            } else if (id.startsWith('discord:')) {
                                discordId = id.replace('discord:', '');
                            } else if (id.startsWith('license:')) {
                                license = id.replace('license:', '');
                            }
                        }
                    }

                    playersList.push({
                        id: p.id,
                        name: p.name || 'Sconosciuto',
                        ping: p.ping !== undefined ? p.ping : -1,
                        steamHex: steamHex || (p.steamHex ? p.steamHex.toLowerCase() : ''),
                        discordId,
                        license,
                        endpoint: p.endpoint || ''
                    });
                }

                return {
                    success: true,
                    players: playersList,
                    count: playersList.length
                };
            }
        }
    } catch (err) {
        // Fallback sotto
    }

    // Tentativo secondario: txAdmin API con token
    if (apiToken) {
        try {
            const res = await fetchWithTimeout(`${url}/player/list`, {
                headers: {
                    'txAdmin-Token': apiToken,
                    'Authorization': `Bearer ${apiToken}`
                }
            }, 3500);
            if (res.ok) {
                const data = await res.json();
                const list = Array.isArray(data) ? data : (data.players || []);
                return {
                    success: true,
                    players: list.map(p => ({
                        id: p.id,
                        name: p.name || 'Sconosciuto',
                        ping: p.ping || 0,
                        steamHex: (p.steamHex || (p.identifiers?.find(i => i.startsWith('steam:')) || '').replace('steam:', '')).toLowerCase(),
                        endpoint: p.endpoint || ''
                    })),
                    count: list.length
                };
            }
        } catch {}
    }

    return {
        success: false,
        error: 'Nessun dato player ricevuto da players.json o txAdmin API. Verifica che il server sia attivo.'
    };
}

/**
 * Invia un ban a txAdmin API per bannare un player solo su quel server
 */
async function banOnTxAdmin(baseUrl, apiToken, { steamHex, reason, duration, author }) {
    const url = cleanUrl(baseUrl);
    if (!url || !apiToken) {
        return { success: false, error: 'URL o Token txAdmin mancanti per l\'azione di ban.' };
    }

    // Normalizzazione durata per txAdmin (es. '2m', '24h', 'permanent')
    let txDuration = '24h';
    if (duration === '24h' || duration === '1d') txDuration = '24h';
    else if (duration === '48h' || duration === '2d') txDuration = '48h';
    else if (duration === '72h' || duration === '3d') txDuration = '72h';
    else if (duration === '30d' || duration === '1m') txDuration = '720h';
    else if (duration === 'perm' || duration === 'permanent') txDuration = 'permanent';
    else if (duration === '2m') txDuration = '2h'; // fallback per test rapido

    const reference = steamHex.startsWith('steam:') ? steamHex : `steam:${steamHex}`;
    const banReason = reason || 'Ban applicato tramite Sentinel Core';

    try {
        const res = await fetchWithTimeout(`${url}/player/ban`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'txAdmin-Token': apiToken,
                'Authorization': `Bearer ${apiToken}`
            },
            body: JSON.stringify({
                reference,
                reason: banReason,
                duration: txDuration,
                author: author || 'Sentinel Core Staff'
            })
        }, 5000);

        if (res.ok) {
            return { success: true, message: 'Ban txAdmin applicato con successo sul server.' };
        } else {
            const errText = await res.text();
            return { success: false, error: `txAdmin ha risposto con codice ${res.status}: ${errText}` };
        }
    } catch (err) {
        return { success: false, error: `Errore connessione txAdmin: ${err.message}` };
    }
}

module.exports = {
    testTxAdminConnection,
    getOnlinePlayers,
    banOnTxAdmin
};

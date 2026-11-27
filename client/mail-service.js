'use strict';

const nodemailer = require('nodemailer');
const configManager = require('./config-manager');

let transporter = null;
let currentTransportSignature = null;

/**
 * Ottiene o inizializza il transporter SMTP basandosi sulla configurazione sicura.
 * Nessuna credenziale è codificata nel sorgente.
 */
function getTransporter() {
    const config = configManager.loadConfig();
    const smtpUser = process.env.SENTINEL_SMTP_USER || config.smtpUser || '';
    const smtpPass = process.env.SENTINEL_SMTP_PASS || config.smtpPass || '';
    const smtpService = process.env.SENTINEL_SMTP_SERVICE || config.smtpService || 'gmail';

    if (!smtpUser || !smtpPass) {
        throw new Error('Configurazione SMTP non presente o incompleta. Configura le credenziali nelle impostazioni Owner.');
    }

    const signature = `${smtpService}:${smtpUser}:${smtpPass}`;
    if (!transporter || currentTransportSignature !== signature) {
        transporter = nodemailer.createTransport({
            service: smtpService,
            auth: {
                user: smtpUser,
                pass: smtpPass
            }
        });
        currentTransportSignature = signature;
    }
    return transporter;
}

function getFromHeader() {
    const config = configManager.loadConfig();
    const smtpUser = process.env.SENTINEL_SMTP_USER || config.smtpUser || 'noreply@sentinelcore.local';
    const fromName = config.botName || 'Sentinel Core Security';
    return `"${fromName}" <${smtpUser}>`;
}

/**
 * Invia email di benvenuto e conferma registrazione Owner/Staff
 */
async function sendRegistrationConfirmation(toEmail, username, password) {
    try {
        const mailer = getTransporter();
        const html = `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #0b1018; color: #edf3f8; padding: 30px; border-radius: 12px; border: 1px solid #2a3a4b; max-width: 520px; margin: 0 auto;">
                <div style="text-align: center; margin-bottom: 25px;">
                    <h2 style="color: #00e7c2; margin: 0; font-size: 24px; letter-spacing: 1px;">🛡️ SENTINEL CORE</h2>
                    <p style="color: #8ba2b5; font-size: 13px; margin: 5px 0 0;">Security & Integrity Suite for FiveM</p>
                </div>
                
                <h3 style="color: #ffffff; font-size: 18px; margin-bottom: 12px;">👑 Registrazione Completata</h3>
                <p style="color: #8ba2b5; font-size: 14px; line-height: 1.5;">Il tuo account è stato configurato con successo in Sentinel Core. Ecco il riepilogo delle tue credenziali:</p>
                
                <div style="background: #111a26; border-radius: 8px; border: 1px solid #1f2c3d; padding: 16px 20px; margin: 20px 0;">
                    <div style="margin-bottom: 10px;">
                        <span style="color: #8ba2b5; font-size: 12px; text-transform: uppercase;">Nome Utente (Username):</span><br>
                        <strong style="color: #00e7c2; font-size: 16px;">${username}</strong>
                    </div>
                    <div style="margin-bottom: 10px;">
                        <span style="color: #8ba2b5; font-size: 12px; text-transform: uppercase;">Email di Sicurezza:</span><br>
                        <strong style="color: #edf3f8; font-size: 15px;">${toEmail}</strong>
                    </div>
                    <div>
                        <span style="color: #8ba2b5; font-size: 12px; text-transform: uppercase;">Password:</span><br>
                        <strong style="color: #edf3f8; font-size: 15px;">${password}</strong>
                    </div>
                </div>
                
                <p style="color: #8ba2b5; font-size: 12px; line-height: 1.5;">Conserva questa email con cura. Se dimentichi le credenziali, potrai recuperare sia il tuo Username che la Password tramite il codice OTP inviato a questo indirizzo.</p>
                
                <hr style="border: 0; border-top: 1px solid #1f2c3d; margin: 25px 0;">
                <p style="color: #55697a; font-size: 11px; text-align: center; margin: 0;">Sentinel Core Security Suite • Notifica automatica di sistema</p>
            </div>
        `;

        await mailer.sendMail({
            from: getFromHeader(),
            to: toEmail,
            subject: '👑 Sentinel Core - Conferma Registrazione Account',
            html
        });

        return { success: true };
    } catch (err) {
        console.error('[MailService] Errore invio conferma registrazione:', err.message);
        return { success: false, error: err.message };
    }
}

/**
 * Invia email con codice OTP (10 minuti di validità) e Username recuperato
 */
async function sendPasswordResetCode(toEmail, code, username) {
    try {
        const mailer = getTransporter();
        const html = `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #0b1018; color: #edf3f8; padding: 30px; border-radius: 12px; border: 1px solid #2a3a4b; max-width: 520px; margin: 0 auto;">
                <div style="text-align: center; margin-bottom: 25px;">
                    <h2 style="color: #00e7c2; margin: 0; font-size: 24px; letter-spacing: 1px;">🛡️ SENTINEL CORE</h2>
                    <p style="color: #8ba2b5; font-size: 13px; margin: 5px 0 0;">Recupero Account & Password</p>
                </div>
                
                <h3 style="color: #ffffff; font-size: 18px; margin-bottom: 12px;">Codice OTP di Sicurezza</h3>
                <p style="color: #8ba2b5; font-size: 14px; line-height: 1.5;">È stata richiesta la procedura di recupero credenziali per l'indirizzo <strong>${toEmail}</strong>.</p>
                
                ${username ? `
                <div style="background: #111a26; border-radius: 8px; border: 1px solid #1f2c3d; padding: 12px 16px; margin: 15px 0;">
                    <span style="color: #8ba2b5; font-size: 12px;">Il tuo Nome Utente registrato è:</span><br>
                    <strong style="color: #00e7c2; font-size: 16px;">${username}</strong>
                </div>` : ''}

                <div style="background: #111a26; border-radius: 8px; border: 1px solid #00e7c2; padding: 20px; text-align: center; margin: 20px 0;">
                    <span style="color: #8ba2b5; font-size: 12px; text-transform: uppercase; letter-spacing: 1px;">Codice OTP Temporaneo:</span><br>
                    <span style="display: inline-block; color: #00e7c2; font-size: 34px; font-weight: bold; letter-spacing: 8px; margin-top: 8px;">${code}</span>
                </div>
                
                <p style="color: #8ba2b5; font-size: 12px; line-height: 1.5;">Inserisci questo codice a 6 cifre nella schermata di recupero per verificare la tua identità e impostare una nuova password. <strong>Il codice scade tra 10 minuti.</strong></p>
                <p style="color: #ff6b6b; font-size: 11px;">Se non hai effettuato tu questa richiesta, ignora questa email e la tua password attuale rimarrà invariata.</p>
                
                <hr style="border: 0; border-top: 1px solid #1f2c3d; margin: 25px 0;">
                <p style="color: #55697a; font-size: 11px; text-align: center; margin: 0;">Sentinel Core Security Suite • Protezione FiveM</p>
            </div>
        `;

        await mailer.sendMail({
            from: getFromHeader(),
            to: toEmail,
            subject: `🔐 [${code}] Codice di recupero Sentinel Core`,
            html
        });

        return { success: true };
    } catch (err) {
        console.error('[MailService] Errore invio codice reset:', err.message);
        return { success: false, error: err.message };
    }
}

/**
 * Invia notifica di avvenuto cambio password
 */
async function sendPasswordChangedNotification(toEmail, username) {
    try {
        const mailer = getTransporter();
        const html = `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #0b1018; color: #edf3f8; padding: 30px; border-radius: 12px; border: 1px solid #2a3a4b; max-width: 520px; margin: 0 auto;">
                <div style="text-align: center; margin-bottom: 25px;">
                    <h2 style="color: #00e7c2; margin: 0; font-size: 24px;">🛡️ SENTINEL CORE</h2>
                </div>
                <h3 style="color: #ffffff; font-size: 18px; margin-bottom: 12px;">✅ Password Aggiornata con Successo</h3>
                <p style="color: #8ba2b5; font-size: 14px; line-height: 1.5;">La password per l'account <strong>${username}</strong> (${toEmail}) è stata appena reimpostata correttamente.</p>
                <p style="color: #8ba2b5; font-size: 12px;">Puoi ora effettuare l'accesso a Sentinel Core con la tua nuova password.</p>
            </div>
        `;

        await mailer.sendMail({
            from: getFromHeader(),
            to: toEmail,
            subject: '✅ Sentinel Core - Password aggiornata con successo',
            html
        });

        return { success: true };
    } catch (err) {
        console.error('[MailService] Errore invio notifica cambio password:', err.message);
        return { success: false, error: err.message };
    }
}

module.exports = {
    sendRegistrationConfirmation,
    sendPasswordResetCode,
    sendPasswordChangedNotification
};

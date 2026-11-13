'use strict';

const nodemailer = require('nodemailer');

const SMTP_CONFIG = {
    service: 'gmail',
    auth: {
        user: 'sentinelcore.bot@gmail.com',
        pass: 'dywj jwur aihy euop'
    }
};

const FROM_HEADER = '"Sentinel Core Security" <sentinelcore.bot@gmail.com>';

let transporter = null;

function getTransporter() {
    if (!transporter) {
        transporter = nodemailer.createTransport(SMTP_CONFIG);
    }
    return transporter;
}

/**
 * Invia email di benvenuto e conferma registrazione Owner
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
                
                <h3 style="color: #ffffff; font-size: 18px; margin-bottom: 12px;">👑 Registrazione Owner Completata</h3>
                <p style="color: #8ba2b5; font-size: 14px; line-height: 1.5;">Il tuo account Proprietario è stato creato con successo su questa postazione. Di seguito trovi il riepilogo delle credenziali di accesso:</p>
                
                <div style="background: #111a26; border-radius: 8px; border: 1px solid #1f2c3d; padding: 16px 20px; margin: 20px 0;">
                    <div style="margin-bottom: 10px;">
                        <span style="color: #8ba2b5; font-size: 12px; text-transform: uppercase;">Nome Utente:</span><br>
                        <strong style="color: #00e7c2; font-size: 15px;">${username}</strong>
                    </div>
                    <div style="margin-bottom: 10px;">
                        <span style="color: #8ba2b5; font-size: 12px; text-transform: uppercase;">Email di Sicurezza:</span><br>
                        <strong style="color: #edf3f8; font-size: 15px;">${toEmail}</strong>
                    </div>
                    <div>
                        <span style="color: #8ba2b5; font-size: 12px; text-transform: uppercase;">Password Master:</span><br>
                        <strong style="color: #edf3f8; font-size: 15px;">${password}</strong>
                    </div>
                </div>
                
                <p style="color: #8ba2b5; font-size: 12px; line-height: 1.5;">Conserva questa email con cura. In caso di smarrimento potrai sempre reimpostare la tua password direttamente da Sentinel Core tramite questa email.</p>
                
                <hr style="border: 0; border-top: 1px solid #1f2c3d; margin: 25px 0;">
                <p style="color: #55697a; font-size: 11px; text-align: center; margin: 0;">Sentinel Core Security Suite &bull; Notifica automatica di sicurezza</p>
            </div>
        `;

        await mailer.sendMail({
            from: FROM_HEADER,
            to: toEmail,
            subject: '👑 Sentinel Core - Conferma Registrazione Owner',
            html
        });

        return { success: true };
    } catch (err) {
        console.error('[EmailService] Errore invio conferma registrazione:', err.message);
        return { success: false, error: err.message };
    }
}

/**
 * Invia email con codice OTP di verifica per il reset password
 */
async function sendPasswordResetCode(toEmail, code) {
    try {
        const mailer = getTransporter();
        const html = `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #0b1018; color: #edf3f8; padding: 30px; border-radius: 12px; border: 1px solid #2a3a4b; max-width: 520px; margin: 0 auto;">
                <div style="text-align: center; margin-bottom: 25px;">
                    <h2 style="color: #00e7c2; margin: 0; font-size: 24px; letter-spacing: 1px;">🛡️ SENTINEL CORE</h2>
                    <p style="color: #8ba2b5; font-size: 13px; margin: 5px 0 0;">Richiesta Reset Password</p>
                </div>
                
                <h3 style="color: #ffffff; font-size: 18px; margin-bottom: 12px;">Codice di Sicurezza per il Recupero</h3>
                <p style="color: #8ba2b5; font-size: 14px; line-height: 1.5;">È stata richiesta la modifica o il recupero della password per l'account associato a <strong>${toEmail}</strong>.</p>
                
                <div style="background: #111a26; border-radius: 8px; border: 1px solid #00e7c2; padding: 20px; text-align: center; margin: 25px 0;">
                    <span style="color: #8ba2b5; font-size: 12px; text-transform: uppercase; letter-spacing: 1px;">Il tuo codice di verifica:</span><br>
                    <span style="display: inline-block; color: #00e7c2; font-size: 32px; font-weight: bold; letter-spacing: 6px; margin-top: 8px;">${code}</span>
                </div>
                
                <p style="color: #8ba2b5; font-size: 12px; line-height: 1.5;">Inserisci questo codice nella finestra di Sentinel Core per confermare la tua identità e impostare la nuova password. Il codice scade tra 15 minuti.</p>
                <p style="color: #ff6b6b; font-size: 11px;">Se non sei stato tu a richiedere questo codice, ignora questo messaggio.</p>
                
                <hr style="border: 0; border-top: 1px solid #1f2c3d; margin: 25px 0;">
                <p style="color: #55697a; font-size: 11px; text-align: center; margin: 0;">Sentinel Core Security Suite &bull; Protezione FiveM</p>
            </div>
        `;

        await mailer.sendMail({
            from: FROM_HEADER,
            to: toEmail,
            subject: `🔒 ${code} è il tuo codice di recupero Sentinel Core`,
            html
        });

        return { success: true };
    } catch (err) {
        console.error('[EmailService] Errore invio codice reset:', err.message);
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
                <h3 style="color: #ffffff; font-size: 18px; margin-bottom: 12px;">✅ Password Modificata con Successo</h3>
                <p style="color: #8ba2b5; font-size: 14px; line-height: 1.5;">La password per l'account <strong>${username}</strong> (${toEmail}) è stata appena modificata.</p>
                <p style="color: #8ba2b5; font-size: 12px;">Se non sei stato tu ad effettuare questa modifica, contatta immediatamente il supporto o reinstalla il server.</p>
            </div>
        `;

        await mailer.sendMail({
            from: FROM_HEADER,
            to: toEmail,
            subject: '✅ Sentinel Core - Password aggiornata con successo',
            html
        });

        return { success: true };
    } catch (err) {
        console.error('[EmailService] Errore invio notifica cambio password:', err.message);
        return { success: false, error: err.message };
    }
}

module.exports = {
    sendRegistrationConfirmation,
    sendPasswordResetCode,
    sendPasswordChangedNotification
};

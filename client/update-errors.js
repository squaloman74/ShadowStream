function getUpdateErrorMessage(error) {
    const statusCode = Number(error?.statusCode ?? error?.response?.statusCode ?? error?.response?.status);

    if (statusCode === 404) {
        return 'Server aggiornamenti non disponibile (404). La nuova versione potrebbe essere in fase di pubblicazione su Codeberg.';
    }
    if (error?.code === 'ERR_UPDATER_NO_PUBLISHED_VERSIONS') {
        return 'Nessuna versione successiva pubblicata. Sei già all’ultima versione rilasciata.';
    }
    if (statusCode === 401 || statusCode === 403) {
        return `Accesso al server di rilascio negato (${statusCode}). Verifica la connessione o riprova più tardi.`;
    }
    return 'Impossibile verificare gli aggiornamenti al momento. Verifica la connessione di rete e riprova.';
}

module.exports = { getUpdateErrorMessage };

'use strict';

function getUpdateErrorMessage(error) {
  const statusCode = Number(error?.statusCode ?? error?.response?.statusCode ?? error?.response?.status);

  if (statusCode === 404 || /404/.test(error?.message || '')) {
    return 'Nessuna release o prerelease trovata su GitHub (404). Verifica il repository o riprova più tardi.';
  }
  if (statusCode === 403 || error?.response?.statusCode === 403 || /403/.test(error?.message || '')) {
    return 'GitHub ha rifiutato il controllo (403). Verifica l’accesso al repository o riprova più tardi.';
  }
  if (error?.code === 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' || /ERR_UPDATER_NO_PUBLISHED_VERSIONS/i.test(error?.message || '')) {
    return 'Nessuna versione beta pubblicata al momento. Sei già all’ultima versione rilasciata.';
  }
  return 'Impossibile controllare gli aggiornamenti. Verifica la connessione e riprova.';
}

module.exports = { getUpdateErrorMessage };

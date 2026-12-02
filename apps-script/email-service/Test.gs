/** Ejecutar manualmente para comprobar autorización de Gmail. */
function testGmailAuthorization() {
  var recipient = Session.getActiveUser().getEmail();
  if (!recipient) throw new Error('No se pudo obtener el correo de la cuenta activa.');
  GmailApp.sendEmail(
    recipient,
    'Prueba de correo - CAE Pileta 26/27',
    'Prueba de autorización de GmailApps Script.',
    { name: getConfig_().senderName }
  );
  Logger.log('Correo de prueba solicitado para: ' + recipient);
}

/** Diagnóstico no destructivo de cuotas y cuenta activa. */
function testServiceStatus() {
  Logger.log('Cuenta activa: ' + Session.getActiveUser().getEmail());
  Logger.log('Cuota diaria restante: ' + MailApp.getRemainingDailyQuota());
  Logger.log('Token configurado: ' + Boolean(getConfig_().token));
}

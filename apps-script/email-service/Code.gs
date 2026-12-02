/** Endpoint HTTP para recibir solicitudes autenticadas desde Netlify. */
function doPost(e) {
  try {
    var payload = e && e.postData && e.postData.contents
      ? JSON.parse(e.postData.contents)
      : {};
    assertAuthorized_(payload.token);

    if (payload.action !== 'send') {
      throw new Error('Acción no válida.');
    }

    sendEmail_(payload);
    // GmailApp.sendEmail no devuelve un identificador real del mensaje.
    return jsonResponse_({ ok: true });
  } catch (error) {
    console.error(error);
    return jsonResponse_({
      ok: false,
      error: safeError_(error)
    });
  }
}

function jsonResponse_(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

function safeError_(error) {
  return error && error.message ? String(error.message).slice(0, 500) : 'Error al procesar el correo.';
}

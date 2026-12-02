/** Envía un mensaje HTML con imágenes CID embebidas usando GmailApp. */
function sendEmail_(payload) {
  var recipient = String(payload.recipient || '').trim().toLowerCase();
  var subject = String(payload.subject || '').trim();
  var htmlBody = String(payload.htmlBody || '');
  var textBody = String(payload.textBody || 'Comprobante del Club Atlético Estudiantes.');
  if (!isValidEmail_(recipient)) throw new Error('Destinatario inválido.');
  if (!subject || !htmlBody) throw new Error('Falta el asunto o el contenido HTML.');

  var config = getConfig_();
  var inlineImages = {};
  (payload.inlineImages || []).forEach(function(image) {
    if (!image.cid || !image.base64) throw new Error('Imagen inline incompleta.');
    var bytes = Utilities.base64Decode(image.base64);
    inlineImages[String(image.cid)] = Utilities.newBlob(
      bytes,
      image.mimeType || 'image/png',
      image.filename || 'imagen.png'
    );
  });

  var options = {
    htmlBody: htmlBody,
    name: config.senderName
  };
  if (Object.keys(inlineImages).length) options.inlineImages = inlineImages;

  GmailApp.sendEmail(recipient, subject, textBody, options);
  return { messageId: 'accepted-' + new Date().getTime() };
}

function isValidEmail_(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

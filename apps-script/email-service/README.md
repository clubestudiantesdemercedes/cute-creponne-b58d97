# CAE - Correos Pileta 26/27

Servicio de envío de comprobantes desde Apps Script usando GmailApp.

## Archivos
- Code.gs: endpoint HTTP (doPost) para Netlify y función de prueba.
- Config.gs: lectura de Script Properties.
- GmailService.gs: envío con GmailApp e imágenes inline.
- EmailTemplate.html: plantilla HTML de prueba/documentación visual.
- Test.gs: prueba manual de autorización y envío.

## Propiedades del proyecto (Script Properties)
Configurar:
- NETLIFY_SHARED_TOKEN: secreto compartido largo y aleatorio.
- SENDER_NAME: Club Atlético Estudiantes (opcional).

## Contrato HTTP previsto
POST JSON:
{
  "token": "secreto",
  "action": "send",
  "recipient": "destinatario@ejemplo.com",
  "subject": "Comprobante de compra",
  "htmlBody": "<html>...</html>",
  "textBody": "Comprobante de compra",
  "inlineImages": [
    {"cid":"qr-123","filename":"permiso-123-qr.png","mimeType":"image/png","base64":"..."}
  ]
}

Respuesta JSON: { "ok": true, "messageId": "..." } o { "ok": false, "error": "..." }.

Netlify deberá enviar el HTML y los QR en base64; Apps Script no consulta directamente la base de datos. La integración con Netlify es una etapa posterior y requiere adaptar su función de envío para este contrato.

## Publicación
Implementar como aplicación web, ejecutar como propietario y permitir acceso según la configuración compatible con el endpoint. El token compartido es obligatorio; no publicar ni compartir el token.

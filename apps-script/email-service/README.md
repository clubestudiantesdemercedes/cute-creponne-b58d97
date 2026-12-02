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

Respuesta JSON: { "ok": true } o { "ok": false, "error": "..." }.
GmailApp.sendEmail no devuelve un identificador real del mensaje, por lo que no se informa un messageId.

Netlify envía el HTML y los QR en base64; Apps Script no consulta directamente la base de datos. La función de Netlify mantiene la cola, deduplicación, estados y reintentos.

## Publicación
Cuando la integración esté lista: implementar como aplicación web, ejecutar como propietario y permitir acceso a la aplicación web desde el endpoint. La validación del token compartido es obligatoria; no publicar ni compartir el token. No implementar hasta que Netlify tenga configuradas las dos variables de entorno.

/** Lee configuración privada desde Project Settings > Script Properties. */
function getConfig_() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('NETLIFY_SHARED_TOKEN');
  if (!token) throw new Error('Falta configurar NETLIFY_SHARED_TOKEN.');
  return {
    token: token,
    senderName: props.getProperty('SENDER_NAME') || 'Club Atlético Estudiantes'
  };
}

function assertAuthorized_(providedToken) {
  var expected = getConfig_().token;
  if (!providedToken || !constantTimeEquals_(String(providedToken), expected)) {
    throw new Error('Solicitud no autorizada.');
  }
}

function constantTimeEquals_(a, b) {
  if (a.length !== b.length) return false;
  var result = 0;
  for (var i = 0; i < a.length; i++) result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return result === 0;
}

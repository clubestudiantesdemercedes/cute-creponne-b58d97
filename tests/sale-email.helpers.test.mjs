import test from 'node:test'
import assert from 'node:assert/strict'
import {
  captureEmailDeliveryAttempt,
  captureEmailQueueCreation,
  DeliveryOutcomeUncertainError,
  buildSaleEmailDeliveryRows,
  getSaleEmailRecipients,
  normalizeSaleEmailAddress,
} from '../src/server/sale-email.helpers.server.ts'

test('una persona con email válido genera un destinatario', () => {
  assert.deepEqual(
    getSaleEmailRecipients([
      { firstName: 'Ana', lastName: 'Pérez', email: 'Ana@Ejemplo.com ' },
    ]),
    [{
      recipientEmail: 'ana@ejemplo.com',
      normalizedEmail: 'ana@ejemplo.com',
      recipientName: 'Ana Pérez',
    }],
  )
})

test('direcciones repetidas se deduplican ignorando mayúsculas y espacios', () => {
  const recipients = getSaleEmailRecipients([
    { firstName: 'Ana', lastName: 'Pérez', email: 'familia@ejemplo.com' },
    { firstName: 'Juan', lastName: 'Pérez', email: ' FAMILIA@EJEMPLO.COM ' },
    { firstName: 'Luz', lastName: 'Pérez', email: 'otra@ejemplo.com' },
  ])
  assert.equal(recipients.length, 2)
  assert.deepEqual(recipients.map((row) => row.normalizedEmail), [
    'familia@ejemplo.com',
    'otra@ejemplo.com',
  ])
})

test('la cola conserva un solo registro por email y asocia la venta', () => {
  assert.deepEqual(
    buildSaleEmailDeliveryRows(57, [
      { firstName: 'Ana', lastName: 'Pérez', email: 'familia@ejemplo.com' },
      { firstName: 'Juan', lastName: 'Pérez', email: ' FAMILIA@EJEMPLO.COM ' },
      { firstName: 'Luz', lastName: 'Pérez', email: 'luz@ejemplo.com' },
    ]),
    [
      {
        saleId: 57,
        recipientEmail: 'familia@ejemplo.com',
        normalizedEmail: 'familia@ejemplo.com',
        recipientName: 'Ana Pérez',
      },
      {
        saleId: 57,
        recipientEmail: 'luz@ejemplo.com',
        normalizedEmail: 'luz@ejemplo.com',
        recipientName: 'Luz Pérez',
      },
    ],
  )
})

test('beneficiarios sin email o con email inválido no generan destinatarios', () => {
  const recipients = getSaleEmailRecipients([
    { firstName: 'Sin', lastName: 'Correo', email: null },
    { firstName: 'Inválido', lastName: 'Uno', email: 'correo-sin-arroba' },
    { firstName: 'Inválido', lastName: 'Dos', email: 'a@ejemplo' },
    { firstName: 'Válido', lastName: 'Tres', email: 'ok@ejemplo.com' },
  ])
  assert.equal(recipients.length, 1)
  assert.equal(recipients[0].recipientEmail, 'ok@ejemplo.com')
})

test('si nadie tiene email válido, no se crea ningún destinatario', () => {
  assert.deepEqual(
    getSaleEmailRecipients([
      { email: null },
      { email: '' },
      { email: 'malformado' },
    ]),
    [],
  )
})

test('un fallo al crear la cola ocurre después de confirmar la venta y no cambia su resultado', async () => {
  let saleCommitted = false
  const result = await (async () => {
    const sale = await Promise.resolve({ id: 42, saleNumber: 'V-TEST-001' })
    saleCommitted = true
    const queue = await captureEmailQueueCreation(async () => {
      throw new Error('Postgres no disponible')
    })
    return { sale, queue }
  })()

  assert.equal(saleCommitted, true)
  assert.deepEqual(result.sale, { id: 42, saleNumber: 'V-TEST-001' })
  assert.equal(result.queue.value, null)
  assert.match(result.queue.error ?? '', /Postgres no disponible/)
})

test('un rechazo del proveedor queda como fallido sin propagar el error', async () => {
  const result = await captureEmailDeliveryAttempt(async () => {
    throw new Error('Gmail rechazó el mensaje (403)')
  })
  assert.equal(result.status, 'fallido')
  assert.equal(result.providerMessageId, null)
  assert.match(result.lastError ?? '', /403/)
})

test('una respuesta incierta requiere revisión antes de reintentar', async () => {
  const result = await captureEmailDeliveryAttempt(async () => {
    throw new DeliveryOutcomeUncertainError('No se pudo confirmar la respuesta')
  })
  assert.equal(result.status, 'en_revision')
  assert.equal(result.providerMessageId, null)
})

test('el envío exitoso puede confirmarse sin un ID de mensaje del proveedor', async () => {
  const result = await captureEmailDeliveryAttempt(async () => null)
  assert.deepEqual(result, {
    status: 'enviado',
    providerMessageId: null,
    lastError: null,
  })
})

test('si el proveedor devuelve un ID, se conserva', async () => {
  const result = await captureEmailDeliveryAttempt(async () => 'gmail-message-123')
  assert.equal(result.status, 'enviado')
  assert.equal(result.providerMessageId, 'gmail-message-123')
})

test('la validación rechaza múltiples direcciones dentro del mismo campo', () => {
  assert.equal(normalizeSaleEmailAddress('a@ejemplo.com, b@ejemplo.com'), null)
})

test('los errores almacenados ocultan posibles tokens bearer', async () => {
  const result = await captureEmailDeliveryAttempt(async () => {
    throw new Error('Bearer abc.def.ghi')
  })
  assert.equal(result.status, 'fallido')
  assert.doesNotMatch(result.lastError ?? '', /abc\.def\.ghi/)
})

test('los mensajes de error de texto se conservan y se limpian', async () => {
  const result = await captureEmailDeliveryAttempt(async () => {
    throw 'Gmail devolvió un error de autorización'
  })
  assert.equal(result.status, 'fallido')
  assert.match(result.lastError ?? '', /autorización/)
})

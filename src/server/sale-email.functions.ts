import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { and, eq, inArray, lt } from 'drizzle-orm'
import QRCode from 'qrcode'
import { db } from './db.server'
import {
  people,
  permits,
  plans,
  saleEmailDeliveries,
  saleItems,
  sales,
} from '../../db/schema'
import { requireUser } from './auth.server'
import {
  captureEmailDeliveryAttempt,
  DeliveryOutcomeUncertainError,
  buildSaleEmailDeliveryRows,
  normalizeSaleEmailAddress,
  safeDeliveryErrorMessage,
} from './sale-email.helpers.server'
import { formatARS, formatDateAR, formatDateTimeAR } from '@/lib/format'

type AppsScriptEmailConfig = {
  url: string
  token: string
}

type InlineQrImage = {
  contentId: string
  filename: string
  content: Buffer
}

type ReceiptItem = {
  itemId: number
  firstName: string
  lastName: string
  dni: string
  planName: string
  conditionType: string
  unitPrice: number
  permitId: number | null
  permitCode: string | null
  startDate: string | null
  endDate: string | null
}

type SaleReceipt = {
  sale: typeof sales.$inferSelect
  items: ReceiptItem[]
  images: InlineQrImage[]
}

function readAppsScriptEmailConfig(): AppsScriptEmailConfig {
  const url = process.env.APPS_SCRIPT_EMAIL_URL?.trim()
  const token = process.env.APPS_SCRIPT_SHARED_TOKEN?.trim()
  const missing = [
    !url ? 'APPS_SCRIPT_EMAIL_URL' : null,
    !token ? 'APPS_SCRIPT_SHARED_TOKEN' : null,
  ].filter(Boolean)

  if (missing.length) {
    throw new Error(
      'Falta configurar en Netlify: ' + missing.join(', ') +
      '. La venta ya quedó registrada; los comprobantes siguen pendientes.',
    )
  }

  if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec(?:\?.*)?$/.test(url!)) {
    throw new Error('APPS_SCRIPT_EMAIL_URL no parece ser una URL válida de implementación de Apps Script.')
  }

  return { url: url!, token: token! }
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function conditionLabel(conditionType: string): string {
  const labels: Record<string, string> = {
    socio: 'Socio',
    deportista: 'Deportista / tarifa reducida',
    no_socio: 'No socio',
    convenio: 'Convenio',
  }
  return labels[conditionType] ?? conditionType
}

function paymentMethodLabel(method: string): string {
  const labels: Record<string, string> = {
    efectivo: 'Efectivo',
    transferencia: 'Transferencia bancaria',
    mercadopago: 'Mercado Pago',
    tarjeta: 'Tarjeta',
    otro: 'Otro',
    sin_cargo: 'Sin cargo',
  }
  return labels[method] ?? method
}

function buildReceiptHtml(
  sale: typeof sales.$inferSelect,
  items: ReceiptItem[],
  recipientName: string,
): string {
  const itemCards = items.map((item, index) => {
    const qr = item.permitId && item.permitCode
      ? '<img src="cid:qr-' + item.permitId +
        '" width="170" height="170" alt="Código QR del permiso ' +
        escapeHtml(item.permitCode) +
        '" style="display:block;width:170px;height:170px;max-width:100%;border:1px solid #dbe3ef;border-radius:8px;background:#fff;padding:6px;" />'
      : '<p style="color:#64748b;font-size:12px;">QR no disponible para este permiso.</p>'

    const permitDetails = item.permitCode
      ? '<p style="margin:10px 0 4px;color:#0c1e4d;font-size:12px;font-weight:700;">Código de permiso</p>' +
        '<p style="margin:0 0 8px;color:#0c1e4d;font-family:monospace;font-size:17px;font-weight:700;letter-spacing:1px;">' +
        escapeHtml(item.permitCode) + '</p>' +
        '<p style="margin:0;color:#475569;font-size:12px;">Vigencia: ' +
        escapeHtml(formatDateAR(item.startDate)) + ' al ' +
        escapeHtml(formatDateAR(item.endDate)) + '</p>'
      : '<p style="color:#b45309;font-size:12px;">No se encontró un permiso asociado a este ítem.</p>'

    return '<tr><td style="padding:18px 0;border-top:1px solid #e2e8f0;">' +
      '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">' +
      '<tr><td style="vertical-align:top;padding-right:16px;">' +
      '<p style="margin:0 0 5px;color:#0c1e4d;font-size:16px;font-weight:700;">' +
      (index + 1) + '. ' + escapeHtml(item.firstName) + ' ' + escapeHtml(item.lastName) + '</p>' +
      '<p style="margin:0 0 8px;color:#475569;font-size:13px;">DNI ' +
      escapeHtml(item.dni) + ' · ' + escapeHtml(item.planName) + '</p>' +
      '<p style="margin:0 0 5px;color:#475569;font-size:12px;">' +
      escapeHtml(conditionLabel(item.conditionType)) + ' · ' +
      escapeHtml(formatARS(item.unitPrice)) + '</p>' + permitDetails +
      '</td><td width="180" align="center" style="vertical-align:top;padding:0 0 0 8px;">' +
      qr + '</td></tr></table></td></tr>'
  }).join('')

  const notes = sale.notes
    ? '<p style="margin:12px 0 0;color:#475569;font-size:12px;">Observaciones: ' +
      escapeHtml(sale.notes) + '</p>'
    : ''

  return '<!doctype html><html lang="es"><head><meta charset="UTF-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="margin:0;padding:24px 10px;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#1e293b;">' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:720px;margin:0 auto;background:#fff;border:1px solid #dbe3ef;border-radius:14px;border-collapse:separate;">' +
    '<tr><td style="padding:24px 26px;background:#0c1e4d;border-radius:14px 14px 0 0;color:#fff;">' +
    '<p style="margin:0 0 5px;font-size:12px;letter-spacing:1.4px;font-weight:700;">CLUB ATLÉTICO ESTUDIANTES</p>' +
    '<h1 style="margin:0;font-size:24px;line-height:1.25;">Comprobante de compra</h1>' +
    '<p style="margin:8px 0 0;color:#dbeafe;font-size:13px;">Natatorio · Mercedes, Buenos Aires</p>' +
    '</td></tr><tr><td style="padding:24px 26px;">' +
    '<p style="margin:0 0 16px;color:#334155;font-size:14px;">Hola ' +
    escapeHtml(recipientName || 'Beneficiario') +
    ', te compartimos el comprobante completo de la compra.</p>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;background:#f8fafc;border:1px solid #e2e8f0;border-radius:9px;">' +
    '<tr><td style="padding:12px 14px;color:#64748b;font-size:12px;">Venta</td><td align="right" style="padding:12px 14px;color:#0c1e4d;font-size:14px;font-weight:700;">' +
    escapeHtml(sale.saleNumber) + '</td></tr>' +
    '<tr><td style="padding:0 14px 12px;color:#64748b;font-size:12px;">Fecha</td><td align="right" style="padding:0 14px 12px;color:#334155;font-size:13px;">' +
    escapeHtml(formatDateTimeAR(sale.createdAt)) + '</td></tr>' +
    '<tr><td style="padding:0 14px 12px;color:#64748b;font-size:12px;">Medio de pago</td><td align="right" style="padding:0 14px 12px;color:#334155;font-size:13px;">' +
    escapeHtml(paymentMethodLabel(sale.paymentMethod)) + '</td></tr>' +
    '<tr><td style="padding:0 14px 12px;color:#64748b;font-size:12px;">Personas incluidas</td><td align="right" style="padding:0 14px 12px;color:#334155;font-size:13px;">' +
    items.length + '</td></tr>' +
    '<tr><td style="padding:12px 14px;border-top:1px solid #e2e8f0;color:#0c1e4d;font-size:14px;font-weight:700;">TOTAL</td><td align="right" style="padding:12px 14px;border-top:1px solid #e2e8f0;color:#b91c1c;font-size:20px;font-weight:700;">' +
    escapeHtml(formatARS(sale.totalAmount)) + '</td></tr></table>' + notes +
    '<h2 style="margin:26px 0 4px;color:#0c1e4d;font-size:17px;">Personas y permisos incluidos</h2>' +
    '<p style="margin:0 0 8px;color:#64748b;font-size:12px;">Este comprobante incluye a todas las personas de la compra, aunque no todas tengan una dirección de correo registrada. Presentá el QR correspondiente al permiso de cada persona.</p>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">' +
    itemCards + '</table>' +
    '<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e2e8f0;color:#64748b;font-size:12px;line-height:1.5;">Conservá este correo como comprobante. Los códigos QR son individuales y verifican los permisos registrados en el sistema del Club Atlético Estudiantes.</p>' +
    '<p style="margin:14px 0 0;color:#0c1e4d;font-size:13px;font-weight:700;">¡Gracias por elegir el Club Atlético Estudiantes!</p>' +
    '</td></tr></table></body></html>'
}

async function buildSaleReceipt(saleId: number): Promise<SaleReceipt> {
  const [sale] = await db
    .select()
    .from(sales)
    .where(eq(sales.id, saleId))

  if (!sale) throw new Error('La venta no existe.')
  if (sale.status === 'anulada') {
    throw new Error('La venta está anulada; no se enviarán comprobantes.')
  }

  // Incluye todos los ítems de la venta. El email del beneficiario no filtra el comprobante.
  const items = await db
    .select({
      itemId: saleItems.id,
      firstName: people.firstName,
      lastName: people.lastName,
      dni: people.dni,
      planName: plans.name,
      conditionType: saleItems.conditionType,
      unitPrice: saleItems.unitPrice,
      permitId: permits.id,
      permitCode: permits.code,
      startDate: permits.startDate,
      endDate: permits.endDate,
    })
    .from(saleItems)
    .innerJoin(people, eq(saleItems.personId, people.id))
    .innerJoin(plans, eq(saleItems.planId, plans.id))
    .leftJoin(permits, eq(permits.saleItemId, saleItems.id))
    .where(eq(saleItems.saleId, saleId))
    .orderBy(saleItems.id)

  const receiptItems = items as ReceiptItem[]
  const images = await Promise.all(
    receiptItems
      .filter((item) => item.permitId != null && item.permitCode)
      .map(async (item) => ({
        contentId: 'qr-' + item.permitId,
        filename: 'permiso-' + item.permitId + '-qr.png',
        content: await QRCode.toBuffer(item.permitCode!, {
          type: 'png',
          errorCorrectionLevel: 'M',
          width: 280,
          margin: 2,
          color: { dark: '#0c1e4d', light: '#ffffff' },
        }),
      })),
  )

  return { sale, items: receiptItems, images }
}

async function sendSaleReceiptEmail({
  config,
  recipientEmail,
  recipientName,
  receipt,
}: {
  config: AppsScriptEmailConfig
  recipientEmail: string
  recipientName: string
  receipt: SaleReceipt
}): Promise<null> {
  const htmlBody = buildReceiptHtml(receipt.sale, receipt.items, recipientName)
  const subject = 'Comprobante de compra — Venta ' + receipt.sale.saleNumber
  const inlineImages = receipt.images.map((image) => ({
    cid: image.contentId,
    filename: image.filename,
    mimeType: 'image/png',
    base64: image.content.toString('base64'),
  }))

  let response: Response
  try {
    response = await fetch(config.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: config.token,
        action: 'send',
        recipient: recipientEmail,
        subject,
        htmlBody,
        textBody: 'Comprobante de compra ' + receipt.sale.saleNumber +
          ' del Club Atlético Estudiantes. Consultá los códigos QR y permisos en la versión HTML de este correo.',
        inlineImages,
      }),
      signal: AbortSignal.timeout(45_000),
    })
  } catch {
    throw new DeliveryOutcomeUncertainError(
      'No se pudo confirmar la respuesta de Apps Script. Revisá Gmail / Enviados antes de reintentar.',
    )
  }

  const payload = await response.json().catch(() => null) as {
    ok?: boolean
    error?: string
  } | null

  if (!response.ok) {
    if (response.status >= 500) {
      throw new DeliveryOutcomeUncertainError(
        'Apps Script respondió con un error ' + response.status +
        '; el resultado del envío es incierto. Revisá Enviados antes de reintentar.',
      )
    }
    throw new Error(
      'Apps Script rechazó el envío (' + response.status + '): ' +
      safeDeliveryErrorMessage(payload?.error || 'respuesta no válida'),
    )
  }

  if (!payload || payload.ok !== true) {
    throw new Error(
      'Apps Script no aceptó el envío: ' +
      safeDeliveryErrorMessage(payload?.error || 'respuesta no válida'),
    )
  }

  // GmailApp no devuelve un ID de mensaje. La confirmación ok:true alcanza
  // para marcar el envío como aceptado, sin inventar un identificador.
  return null
}

/**
 * Recupera una cola que no pudo crearse después de confirmar la venta.
 * La restricción única por venta/destinatario evita duplicados si dos
 * operadores intentan recuperar la misma cola al mismo tiempo.
 */
async function ensureSaleEmailQueue(saleId: number): Promise<void> {
  const [existing] = await db
    .select({ id: saleEmailDeliveries.id })
    .from(saleEmailDeliveries)
    .where(eq(saleEmailDeliveries.saleId, saleId))
    .limit(1)

  if (existing) return

  const salePeople = await db
    .select({
      email: people.email,
      firstName: people.firstName,
      lastName: people.lastName,
    })
    .from(saleItems)
    .innerJoin(people, eq(saleItems.personId, people.id))
    .where(eq(saleItems.saleId, saleId))
    .orderBy(saleItems.id)

  const deliveryRows = buildSaleEmailDeliveryRows(saleId, salePeople)
  if (!deliveryRows.length) return

  await db
    .insert(saleEmailDeliveries)
    .values(deliveryRows)
    .onConflictDoNothing({
      target: [
        saleEmailDeliveries.saleId,
        saleEmailDeliveries.normalizedEmail,
      ],
    })
}

const ProcessSaleEmailInput = z.object({
  saleId: z.number().int().positive(),
  retryUncertain: z.boolean().optional().default(false),
})

export const processSaleEmailDeliveries = createServerFn({ method: 'POST' })
  .inputValidator(ProcessSaleEmailInput)
  .handler(async ({ data }) => {
    const user = await requireUser()
    if (user.role !== 'admin' && user.role !== 'operador') {
      throw new Error('No tenés permisos para enviar comprobantes.')
    }

    const [sale] = await db
      .select({ id: sales.id, status: sales.status })
      .from(sales)
      .where(eq(sales.id, data.saleId))

    if (!sale) throw new Error('La venta no existe.')

    const listCurrentDeliveries = () => db
      .select({
        id: saleEmailDeliveries.id,
        recipientEmail: saleEmailDeliveries.recipientEmail,
        recipientName: saleEmailDeliveries.recipientName,
        status: saleEmailDeliveries.status,
        attempts: saleEmailDeliveries.attempts,
        lastAttemptAt: saleEmailDeliveries.lastAttemptAt,
        sentAt: saleEmailDeliveries.sentAt,
        providerMessageId: saleEmailDeliveries.providerMessageId,
        lastError: saleEmailDeliveries.lastError,
      })
      .from(saleEmailDeliveries)
      .where(eq(saleEmailDeliveries.saleId, data.saleId))
      .orderBy(saleEmailDeliveries.id)

    if (sale.status === 'anulada') return listCurrentDeliveries()

    // Si la cola falló al prepararse después de la venta, se reconstruye
    // desde los beneficiarios actuales. Si no hay emails válidos, no se crea nada.
    await ensureSaleEmailQueue(data.saleId)

    // Un proceso interrumpido no se reenvía a ciegas: pasa a revisión manual.
    const staleBefore = new Date(Date.now() - 10 * 60 * 1000)
    await db
      .update(saleEmailDeliveries)
      .set({
        status: 'en_revision',
        lastError: 'El intento anterior quedó interrumpido. Revisá Gmail / Enviados antes de reintentar.',
        updatedAt: new Date(),
      })
      .where(and(
        eq(saleEmailDeliveries.saleId, data.saleId),
        eq(saleEmailDeliveries.status, 'procesando'),
        lt(saleEmailDeliveries.lastAttemptAt, staleBefore),
      ))

    const retryStatuses = data.retryUncertain
      ? ['pendiente', 'fallido', 'en_revision']
      : ['pendiente', 'fallido']

    const candidates = await db
      .select()
      .from(saleEmailDeliveries)
      .where(and(
        eq(saleEmailDeliveries.saleId, data.saleId),
        inArray(saleEmailDeliveries.status, retryStatuses),
      ))
      .orderBy(saleEmailDeliveries.id)

    if (!candidates.length) return listCurrentDeliveries()

    const receipt = await buildSaleReceipt(data.saleId)

    let config: AppsScriptEmailConfig | null = null
    let configurationError: unknown = null

    try {
      config = readAppsScriptEmailConfig()
    } catch (error) {
      configurationError = error
    }

    for (const candidate of candidates) {
      const now = new Date()
      const [claimed] = await db
        .update(saleEmailDeliveries)
        .set({
          status: 'procesando',
          attempts: candidate.attempts + 1,
          lastAttemptAt: now,
          lastError: null,
          updatedAt: now,
        })
        .where(and(
          eq(saleEmailDeliveries.id, candidate.id),
          eq(saleEmailDeliveries.saleId, data.saleId),
          inArray(saleEmailDeliveries.status, retryStatuses),
        ))
        .returning({ id: saleEmailDeliveries.id })

      // Evita que dos clics simultáneos envíen dos veces al mismo destinatario.
      if (!claimed) continue

      const attempt = await captureEmailDeliveryAttempt(async () => {
        if (configurationError) throw configurationError
        if (!config) {
          throw new Error('No se pudo configurar el servicio de correo de Apps Script.')
        }

        return sendSaleReceiptEmail({
          config,
          recipientEmail: candidate.normalizedEmail,
          recipientName: candidate.recipientName,
          receipt,
        })
      })

      await db
        .update(saleEmailDeliveries)
        .set({
          status: attempt.status,
          providerMessageId: attempt.providerMessageId,
          lastError: attempt.lastError,
          sentAt: attempt.status === 'enviado' ? new Date() : null,
          updatedAt: new Date(),
        })
        .where(eq(saleEmailDeliveries.id, candidate.id))
    }

    return listCurrentDeliveries()
  })

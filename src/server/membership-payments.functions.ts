import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm'
import { db } from './db.server'
import { auditLogs, membershipPaymentRecords, members, people } from '../../db/schema'
import { requireUser } from './auth.server'

function digits(value: string) {
  return value.replace(/\D/g, '')
}

function slug(value: string) {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const firstLine = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? ''
  const delimiter = (firstLine.match(/;/g) ?? []).length >= (firstLine.match(/,/g) ?? []).length ? ';' : ','
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (char === '"') quoted = false
      else field += char
    } else if (char === '"') quoted = true
    else if (char === delimiter) { row.push(field.trim()); field = '' }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++
      row.push(field.trim()); rows.push(row); row = []; field = ''
    } else field += char
  }
  if (field.length || row.length) { row.push(field.trim()); rows.push(row) }
  return rows.filter((r) => r.some((v) => v !== ''))
}

function isValidCalendarDate(iso: string): boolean {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return false
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function parseDate(value: string): string | null {
  const raw = value.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return isValidCalendarDate(raw) ? raw : null
  const match = raw.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/)
  if (match) {
    const iso = `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`
    return isValidCalendarDate(iso) ? iso : null
  }
  if (/^\d{1,5}(?:\.0+)?$/.test(raw)) {
    const serial = Number(raw)
    if (serial < 1 || serial > 100000) return null
    const iso = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000).toISOString().slice(0, 10)
    return isValidCalendarDate(iso) ? iso : null
  }
  return null
}

function parsePeriod(value: string): string | null {
  const raw = value.trim()
  let match = raw.match(/^(\d{4})[-/](\d{1,2})$/)
  if (match) return Number(match[2]) >= 1 && Number(match[2]) <= 12 ? `${match[1]}-${match[2].padStart(2, '0')}` : null
  match = raw.match(/^(\d{1,2})[-/](\d{4})$/)
  if (match) return Number(match[1]) >= 1 && Number(match[1]) <= 12 ? `${match[2]}-${match[1].padStart(2, '0')}` : null
  return null
}

type ParsedRow = {
  rowNumber: number
  dni: string
  memberNumber: string
  lastName: string
  firstName: string
  paymentDate: string
  period: string
  externalKey: string
  amount: number
  paymentMethod: 'efectivo' | 'transferencia'
  receiptNumber: string | null
  notes: string | null
  personId: number | null
  status: 'nuevo' | 'actualizar' | 'error' | 'no_encontrado'
  message: string
}

async function buildImportPreview(csv: string): Promise<ParsedRow[]> {
  const rows = parseCsv(csv)
  if (rows.length < 2) throw new Error('El archivo debe tener encabezados y al menos un registro.')
  const headers = rows[0].map(slug)
  const find = (...aliases: string[]) => headers.findIndex((h) => aliases.includes(h))
  const ix = {
    date: find('fecha', 'fechacobro', 'fechapago'),
    dni: find('dni', 'documento', 'numerodocumento'),
    member: find('numerosocio', 'nsocio', 'socio'),
    last: find('apellido', 'apellidos'),
    first: find('nombre', 'nombres'),
    period: find('periodo', 'periodoabonado', 'mesabonado'),
    amount: find('importe', 'monto', 'valor'),
    method: find('formadepago', 'mediodepago', 'metododepago'),
    receipt: find('recibo', 'numerorecibo', 'comprobante', 'numerocomprobante'),
    notes: find('observaciones', 'notas'),
  }
  const required = ['date', 'dni', 'member', 'last', 'first', 'period', 'amount', 'method'] as const
  const missing = required.filter((key) => ix[key] < 0)
  if (missing.length) throw new Error('Faltan columnas obligatorias: fecha, DNI, número de socio, apellido, nombre, período, importe y forma de pago.')

  const allMembers = await db.select({
    personId: people.id, dni: people.dni, firstName: people.firstName, lastName: people.lastName,
    memberNumber: members.memberNumber,
  }).from(members).innerJoin(people, eq(members.personId, people.id))
  const byDni = new Map(allMembers.map((m) => [digits(m.dni), m]))
  const seen = new Set<string>()

  return rows.slice(1).map((values, index): ParsedRow => {
    const get = (key: keyof typeof ix) => ix[key] >= 0 ? (values[ix[key]] ?? '').trim() : ''
    const dni = digits(get('dni'))
    const memberNumber = get('member')
    const paymentDate = parseDate(get('date')) ?? ''
    const period = parsePeriod(get('period')) ?? ''
    const amountRaw = get('amount').replace(/\$/g, '').replace(/\s/g, '').replace(/\./g, '').replace(',', '.')
    const amount = Number(amountRaw)
    const methodRaw = slug(get('method'))
    const paymentMethod = methodRaw === 'efectivo' ? 'efectivo' : methodRaw === 'transferencia' ? 'transferencia' : null
    const base = {
      rowNumber: index + 2, dni, memberNumber, lastName: get('last'), firstName: get('first'),
      paymentDate, period, amount: Number.isFinite(amount) ? Math.round(amount) : 0,
      paymentMethod: (paymentMethod ?? 'efectivo') as 'efectivo' | 'transferencia',
      receiptNumber: get('receipt') || null, notes: get('notes') || null,
      personId: null as number | null, externalKey: '',
    }
    if (!dni || dni.length < 6 || !memberNumber || !base.lastName || !base.firstName || !paymentDate || !period || amount <= 0 || !Number.isInteger(amount) || !paymentMethod) {
      return { ...base, status: 'error', message: 'Datos incompletos o inválidos. Revisá fecha, DNI, socio, nombres, período, importe y forma de pago.' }
    }
    const member = byDni.get(dni)
    if (!member || member.memberNumber !== memberNumber) {
      return { ...base, status: 'no_encontrado', message: 'El DNI y el número de socio no coinciden con un socio registrado.' }
    }
    const externalKey = [member.personId, period].join('|')
    if (seen.has(externalKey)) return { ...base, personId: member.personId, externalKey, status: 'error', message: 'Este socio ya tiene un cobro para ese período dentro del archivo. Debe quedar un solo registro por período.' }
    seen.add(externalKey)
    return { ...base, personId: member.personId, externalKey, status: 'nuevo', message: 'Registro listo para importar.' }
  })
}

const SearchInput = z.object({ query: z.string().trim().min(1).max(100) })
export const searchMembershipPayments = createServerFn({ method: 'GET' })
  .inputValidator(SearchInput)
  .handler(async ({ data }) => {
    await requireUser(['admin', 'operador'])
    const query = data.query.trim()
    const normalizedDni = digits(query)
    const rows = await db.select({
      personId: people.id, dni: people.dni, firstName: people.firstName, lastName: people.lastName,
      memberNumber: members.memberNumber, memberStatus: members.memberStatus,
    }).from(members).innerJoin(people, eq(members.personId, people.id))
      const nameParts = query.split(/\\s+/).filter(Boolean)
    const nameMatch = nameParts.length > 1
      ? and(...nameParts.map((part) => or(
          ilike(people.lastName, `%${part}%`),
          ilike(people.firstName, `%${part}%`),
        )))
      : undefined
    const searchConditions = [
      ilike(people.lastName, `%${query}%`),
      ilike(people.firstName, `%${query}%`),
      ilike(members.memberNumber, `%${query}%`),
      ...(nameMatch ? [nameMatch] : []),
      ...(normalizedDni.length >= 4 ? [sql`regexp_replace(${people.dni}, '[^0-9]', '', 'g') ILIKE ${`%${normalizedDni}%`}`] : []),
    ]
    .where(or(...searchConditions)).limit(30)
    return Promise.all(rows.map(async (person) => {
      const [latest] = await db.select().from(membershipPaymentRecords)
        .where(eq(membershipPaymentRecords.personId, person.personId))
        .orderBy(desc(membershipPaymentRecords.period), desc(membershipPaymentRecords.paymentDate)).limit(1)
      return { ...person, latestPayment: latest ?? null }
    }))
  })

export const getMembershipPaymentHistory = createServerFn({ method: 'GET' })
  .inputValidator(z.object({ personId: z.number().int().positive() }))
  .handler(async ({ data }) => {
    await requireUser(['admin', 'operador'])
    const [person] = await db.select({
      personId: people.id, dni: people.dni, firstName: people.firstName, lastName: people.lastName,
      memberNumber: members.memberNumber, memberStatus: members.memberStatus,
    }).from(members).innerJoin(people, eq(members.personId, people.id))
      .where(eq(people.id, data.personId)).limit(1)
    if (!person) throw new Error('No se encontró el socio.')
    const payments = await db.select().from(membershipPaymentRecords)
      .where(eq(membershipPaymentRecords.personId, data.personId))
      .orderBy(desc(membershipPaymentRecords.period), desc(membershipPaymentRecords.paymentDate)).limit(24)
    return { person, payments }
  })

const ImportInput = z.object({ csv: z.string().min(1).max(5_000_000) })
export const previewMembershipPaymentImport = createServerFn({ method: 'POST' })
  .inputValidator(ImportInput)
  .handler(async ({ data }) => {
    await requireUser(['admin'])
    const rows = await buildImportPreview(data.csv)
    const existing = await db.select({ personId: membershipPaymentRecords.personId, period: membershipPaymentRecords.period }).from(membershipPaymentRecords)
    const existingKeys = new Set(existing.map((r) => [r.personId, r.period].join('|')))
    for (const row of rows) {
      if (row.status === 'nuevo' && existingKeys.has([row.personId, row.period].join('|'))) {
        row.status = 'actualizar'
        row.message = 'Este cobro ya fue importado; se actualizará con los datos del archivo.'
      }
    }
    return {
      rows,
      newCount: rows.filter((r) => r.status === 'nuevo').length,
      updateCount: rows.filter((r) => r.status === 'actualizar').length,
      notFoundCount: rows.filter((r) => r.status === 'no_encontrado').length,
      errorCount: rows.filter((r) => r.status === 'error').length,
    }
  })

export const confirmMembershipPaymentImport = createServerFn({ method: 'POST' })
  .inputValidator(ImportInput)
  .handler(async ({ data }) => {
    const user = await requireUser(['admin'])
    const rows = await buildImportPreview(data.csv)
    const errors = rows.filter((r) => r.status === 'error' || r.status === 'no_encontrado')
    if (errors.length) throw new Error('El archivo contiene errores o socios no identificados. Corregilos antes de confirmar.')
    let inserted = 0
    let updated = 0
    await db.transaction(async (tx) => {
      for (const row of rows) {
        if (!row.personId) throw new Error(`No se pudo identificar el socio en la fila ${row.rowNumber}.`)
        const [existing] = await tx.select({ id: membershipPaymentRecords.id })
          .from(membershipPaymentRecords)
          .where(and(eq(membershipPaymentRecords.personId, row.personId), eq(membershipPaymentRecords.period, row.period)))
          .limit(1)
        const values = {
          memberNumber: row.memberNumber, paymentDate: row.paymentDate, amount: row.amount,
          paymentMethod: row.paymentMethod, receiptNumber: row.receiptNumber, notes: row.notes,
          externalKey: row.externalKey, source: 'importacion', createdByUserId: user.userId, updatedAt: new Date(),
        }
        if (existing) {
          await tx.update(membershipPaymentRecords).set(values).where(eq(membershipPaymentRecords.id, existing.id))
          updated++
        } else {
          await tx.insert(membershipPaymentRecords).values({ ...values, personId: row.personId, period: row.period })
          inserted++
        }
      }
      await tx.insert(auditLogs).values({
        userId: user.userId, action: 'importar_pagos_cuotas', entityType: 'membership_payment_records',
        details: { inserted, updated, total: rows.length },
      })
    })
    return { inserted, updated, total: rows.length }
  })


const SaleAlertInput = z.object({ personId: z.number().int().positive() })

export const getMembershipPaymentSaleAlert = createServerFn({ method: 'GET' })
  .inputValidator(SaleAlertInput)
  .handler(async ({ data }) => {
    await requireUser(['admin', 'operador'])
    const [latest] = await db.select({
      period: membershipPaymentRecords.period,
    }).from(membershipPaymentRecords)
      .where(eq(membershipPaymentRecords.personId, data.personId))
      .orderBy(desc(membershipPaymentRecords.period))
      .limit(1)

    if (!latest) return { latestPeriod: null, periodsBehind: null, showAlert: false }

    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Argentina/Buenos_Aires',
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(new Date())
    const currentYear = Number(parts.find((part) => part.type === 'year')?.value)
    const currentMonth = Number(parts.find((part) => part.type === 'month')?.value)
    const [paidYear, paidMonth] = latest.period.split('-').map(Number)
    const currentIndex = currentYear * 12 + currentMonth
    const paidIndex = paidYear * 12 + paidMonth
    const periodsBehind = currentIndex - paidIndex

    return {
      latestPeriod: latest.period,
      periodsBehind,
      showAlert: periodsBehind > 2,
    }
  })

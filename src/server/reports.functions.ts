import { createServerFn } from '@tanstack/react-start'
import { eq, count, sum } from 'drizzle-orm'
import { db } from './db.server'
import {
  people,
  members,
  sales,
  saleItems,
  fieldEntryCharges,
  payments,
  entries,
  permits,
  conventions,
  conventionBeneficiaries,
  plans,
} from '../../db/schema'
import { requireUser } from './auth.server'
import { dateISOArgentina } from '@/lib/format'

function toCsv(headers: string[], rows: (string | number | null | undefined)[][]) {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v)
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  // BOM UTF-8 para que Excel (Windows) lea bien tildes y ñ
  const body = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join(
    '\n',
  )
  return '\uFEFF' + body
}

function toDateISO(value: unknown): string {
  if (!value) return ''
  return dateISOArgentina(value)
}

function toISOString(value: unknown): string {
  if (!value) return ''
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

const DateRangeInput = (data: { dateFrom?: string; dateTo?: string } | undefined) =>
  data ?? {}

function inDateRange(day: string, dateFrom?: string, dateTo?: string) {
  if (dateFrom && day < dateFrom) return false
  if (dateTo && day > dateTo) return false
  return true
}

export const exportPeopleCsv = createServerFn({ method: 'GET' })
  .inputValidator(DateRangeInput)
  .handler(async () => {
    await requireUser()
    const rows = await db.select().from(people)
    return toCsv(
      ['id', 'dni', 'nombre', 'apellido', 'telefono', 'email', 'domicilio', 'estado'],
      rows.map((p) => [p.id, p.dni, p.firstName, p.lastName, p.phone, p.email, p.address, p.status]),
    )
  })

export const exportMembersCsv = createServerFn({ method: 'GET' })
  .inputValidator(DateRangeInput)
  .handler(async () => {
    await requireUser()
    const rows = await db
      .select({ member: members, person: people })
      .from(members)
      .innerJoin(people, eq(members.personId, people.id))
    return toCsv(
      ['numero_socio', 'dni', 'nombre', 'apellido', 'fecha_alta_socio', 'estado_socio'],
      rows.map((r) => [
        r.member.memberNumber,
        r.person.dni,
        r.person.firstName,
        r.person.lastName,
        r.member.memberSince,
        r.member.memberStatus,
      ]),
    )
  })

export const exportSalesCsv = createServerFn({ method: 'GET' })
  .inputValidator(DateRangeInput)
  .handler(async ({ data }) => {
    await requireUser()

    const planRows = await db
      .select({
        sale: sales,
        item: saleItems,
        person: people,
        plan: plans,
      })
      .from(saleItems)
      .innerJoin(sales, eq(saleItems.saleId, sales.id))
      .innerJoin(people, eq(saleItems.personId, people.id))
      .innerJoin(plans, eq(saleItems.planId, plans.id))

    const fieldRows = await db
      .select({
        sale: sales,
        charge: fieldEntryCharges,
        person: people,
      })
      .from(fieldEntryCharges)
      .innerJoin(sales, eq(fieldEntryCharges.saleId, sales.id))
      .innerJoin(people, eq(fieldEntryCharges.personId, people.id))

    const headers = [
      'numero_venta', 'fecha', 'metodo_pago', 'numero_recibo',
      'estado_venta', 'total_venta', 'dni', 'apellido', 'nombre',
      'tipo_condicion', 'concepto', 'importe_item',
    ]
    const planCsvRows = planRows
      .filter((r) => inDateRange(toDateISO(r.sale.createdAt), data?.dateFrom, data?.dateTo))
      .map((r) => [
        r.sale.saleNumber, toISOString(r.sale.createdAt), r.sale.paymentMethod,
        r.sale.receiptNumber, r.sale.status, r.sale.totalAmount, r.person.dni,
        r.person.lastName, r.person.firstName, r.item.isSportsParent ? 'padre_deportista' : r.item.conditionType,
        r.plan.name, r.item.unitPrice,
      ])
    const fieldCsvRows = fieldRows
      .filter((r) => inDateRange(toDateISO(r.sale.createdAt), data?.dateFrom, data?.dateTo))
      .map((r) => [
        r.sale.saleNumber, toISOString(r.sale.createdAt), r.sale.paymentMethod,
        r.sale.receiptNumber, r.sale.status, r.sale.totalAmount, r.person.dni,
        r.person.lastName, r.person.firstName, r.charge.category,
        'Ingreso al campo de deportes', r.charge.amount,
      ])

    return toCsv(headers, [...planCsvRows, ...fieldCsvRows])
  })

export const exportPaymentsCsv = createServerFn({ method: 'GET' })
  .inputValidator(DateRangeInput)
  .handler(async ({ data }) => {
    await requireUser()
    const rows = await db.select().from(payments)
    const filtered = rows.filter((p) =>
      inDateRange(toDateISO(p.createdAt), data.dateFrom, data.dateTo),
    )
    return toCsv(
      ['id', 'venta_id', 'importe', 'metodo', 'estado', 'fecha'],
      filtered.map((p) => [
        p.id,
        p.saleId,
        p.amount,
        p.method,
        p.status,
        toISOString(p.createdAt),
      ]),
    )
  })

export const exportEntriesCsv = createServerFn({ method: 'GET' })
  .inputValidator(DateRangeInput)
  .handler(async ({ data }) => {
    await requireUser()
    const rows = await db
      .select({
        entry: entries,
        person: people,
        fieldCharge: fieldEntryCharges,
        convention: conventions,
      })
      .from(entries)
      .innerJoin(people, eq(entries.personId, people.id))
      .leftJoin(fieldEntryCharges, eq(entries.fieldEntryChargeId, fieldEntryCharges.id))
      .leftJoin(conventions, eq(fieldEntryCharges.conventionId, conventions.id))

    const filtered = rows.filter((r) =>
      inDateRange(toDateISO(r.entry.occurredAt), data.dateFrom, data.dateTo),
    )

    return toCsv(
      ['fecha_hora', 'dni', 'nombre', 'apellido', 'tipo', 'metodo', 'importe_ingreso_campo', 'categoria_ingreso', 'convenio', 'motivo_exencion'],
      filtered.map((r) => [
        toISOString(r.entry.occurredAt),
        r.person.dni,
        r.person.firstName,
        r.person.lastName,
        r.entry.entryType,
        r.entry.method,
        r.fieldCharge?.amount ?? '',
        r.fieldCharge?.category ?? '',
        r.convention?.name ?? '',
        r.fieldCharge?.exemptionReason ?? '',
      ]),
    )
  })

export const exportPermitsCsv = createServerFn({ method: 'GET' })
  .inputValidator(DateRangeInput)
  .handler(async ({ data }) => {
    await requireUser()
    const rows = await db
      .select({
        permit: permits,
        person: people,
        plan: plans,
        item: saleItems,
        saleCreatedAt: sales.createdAt,
      })
      .from(permits)
      .innerJoin(people, eq(permits.personId, people.id))
      .innerJoin(plans, eq(permits.planId, plans.id))
      .innerJoin(saleItems, eq(permits.saleItemId, saleItems.id))
      .innerJoin(sales, eq(saleItems.saleId, sales.id))

    // Filtra por la fecha de la venta que generó el permiso, no por su vencimiento.
    const filtered = rows.filter((r) =>
      inDateRange(toDateISO(r.saleCreatedAt), data.dateFrom, data.dateTo),
    )

    return toCsv(
      ['codigo', 'dni', 'nombre', 'apellido', 'plan', 'condicion', 'inicio', 'vencimiento', 'estado'],
      filtered.map((r) => [
        r.permit.code,
        r.person.dni,
        r.person.firstName,
        r.person.lastName,
        r.plan.name,
        r.item.isSportsParent ? 'padre_deportista' : r.permit.conditionType,
        r.permit.startDate,
        r.permit.endDate,
        r.permit.status,
      ]),
    )
  })

export const exportConventionsCsv = createServerFn({ method: 'GET' })
  .inputValidator(DateRangeInput)
  .handler(async () => {
    await requireUser()
    const rows = await db.select().from(conventions)
    return toCsv(
      ['nombre', 'tipo', 'estado', 'inicio', 'fin', 'beneficio'],
      rows.map((c) => [c.name, c.type, c.status, c.startDate, c.endDate, c.benefit]),
    )
  })

export const exportBeneficiariesCsv = createServerFn({ method: 'GET' })
  .inputValidator(DateRangeInput)
  .handler(async () => {
    await requireUser()
    const rows = await db
      .select({
        beneficiary: conventionBeneficiaries,
        person: people,
        convention: conventions,
      })
      .from(conventionBeneficiaries)
      .innerJoin(people, eq(conventionBeneficiaries.personId, people.id))
      .innerJoin(conventions, eq(conventionBeneficiaries.conventionId, conventions.id))
    return toCsv(
      ['convenio', 'dni', 'nombre', 'apellido', 'codigo_empleado', 'estado'],
      rows.map((r) => [
        r.convention.name,
        r.person.dni,
        r.person.firstName,
        r.person.lastName,
        r.beneficiary.employeeCode,
        r.beneficiary.status,
      ]),
    )
  })

export const getConventionsReport = createServerFn({ method: 'GET' }).handler(async () => {
  await requireUser()
  const conventionRows = await db.select().from(conventions)
  const results = []
  for (const c of conventionRows) {
    const [beneficiaryCount] = await db
      .select({ n: count() })
      .from(conventionBeneficiaries)
      .where(eq(conventionBeneficiaries.conventionId, c.id))
    const [activePermits] = await db
      .select({ n: count() })
      .from(permits)
      .where(eq(permits.conventionId, c.id))
    const entryRows = await db
      .select({ entry: entries })
      .from(entries)
      .innerJoin(permits, eq(entries.permitId, permits.id))
      .where(eq(permits.conventionId, c.id))
    const [recaudacionRow] = await db
      .select({ total: sum(saleItems.unitPrice) })
      .from(saleItems)
      .where(eq(saleItems.conventionId, c.id))
    results.push({
      convention: {
        id: c.id,
        name: c.name,
        type: c.type,
        status: c.status,
      },
      beneficiaryCount: beneficiaryCount?.n ?? 0,
      activePermits: activePermits?.n ?? 0,
      entryCount: entryRows.length,
      recaudacion: Number(recaudacionRow?.total ?? 0),
    })
  }
  return results
})
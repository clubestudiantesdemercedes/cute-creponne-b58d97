import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { eq, inArray, and, gte, lte, desc, ne } from 'drizzle-orm'
import { db } from './db.server'
import {
  sales,
  saleItems,
  fieldEntryCharges,
  saleEmailDeliveries,
  payments,
  permits,
  plans,
  people,
  members,
  auditLogs,
  entries,
  cashClosures,
  users,
  conventions,
  conventionBeneficiaries,
} from '../../db/schema'
import { readSportsParentPlanConfig } from './sports-parent.server'
import { requireUser } from './auth.server'
import {
  computePermitDates,
  dayAfterISO,
  randomCode,
  generateSaleNumber,
} from '@/lib/permit'
import { todayISO, dateISOArgentina } from '@/lib/format'
import { resolvePrice } from './prices.db.server'
import {
  buildSaleEmailDeliveryRows,
  captureEmailQueueCreation,
} from './sale-email.helpers.server'

const SaleItemInput = z.object({
  personId: z.number(),
  conditionType: z.enum(['socio', 'deportista', 'no_socio', 'convenio']),
  conventionId: z.number().optional().nullable(),
  planId: z.number(),
  isJubilado: z.boolean().optional().default(false),
  isSportsParent: z.boolean().optional().default(false),
})

const CreateSaleInput = z.object({
  applyFamilyDiscount: z.boolean().optional().default(false),
  items: z.array(SaleItemInput).default([]),
  fieldEntries: z.array(z.object({
    personId: z.number(),
    isJubilado: z.boolean().optional().default(false),
    conventionId: z.number().optional().nullable(),
  })).default([]),
  paymentMethod: z.enum([
    'efectivo',
    'transferencia',
    'mercadopago',
    'tarjeta',
    'otro',
    'sin_cargo',
  ]),
  receiptNumber: z.string().trim().max(80).optional().nullable(),
  notes: z.string().optional().nullable(),
}).superRefine((data, ctx) => {
  if (data.items.length === 0 && data.fieldEntries.length === 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Agregá al menos un plan o un ingreso al campo.', path: ['items'] })
  }
  if (data.paymentMethod !== 'sin_cargo' && !data.receiptNumber?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Ingresá el número del recibo manual para confirmar la venta.',
      path: ['receiptNumber'],
    })
  }
  if (data.paymentMethod === 'sin_cargo' && data.receiptNumber?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Los registros sin cargo no llevan número de recibo.',
      path: ['receiptNumber'],
    })
  }
})

function ageYearsFromBirthDate(
  birthDate: string | Date | null | undefined,
): number | null {
  if (!birthDate) return null
  const raw =
    typeof birthDate === 'string' ? birthDate : birthDate.toISOString()
  const birth = new Date(raw.includes('T') ? raw : raw + 'T00:00:00')
  if (Number.isNaN(birth.getTime())) return null
  const today = new Date(todayISO() + 'T00:00:00')
  let age = today.getFullYear() - birth.getFullYear()
  const m = today.getMonth() - birth.getMonth()
  if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age -= 1
  return age
}

type PriceCondition = 'socio' | 'deportista' | 'no_socio' | 'convenio'

async function resolveSaleUnitPrice(item: {
  personId: number
  conditionType: PriceCondition
  conventionId: number | null
  planId: number
  isJubilado?: boolean
}): Promise<{ conditionType: PriceCondition; unitPrice: number }> {
  const [person] = await db
    .select()
    .from(people)
    .where(eq(people.id, item.personId))

  if (!person) {
    throw new Error('Persona inválida en la venta.')
  }

  const [member] = await db
    .select()
    .from(members)
    .where(eq(members.personId, item.personId))

  const age = ageYearsFromBirthDate(person.birthDate)
  const category = (member?.category as string | undefined) ?? 'general'

  let conditionType: PriceCondition = item.conditionType

  if (item.conditionType === 'convenio') {
    conditionType = 'convenio'
  } else if (member && item.isJubilado) {
    conditionType = 'deportista'
  } else if (member) {
    if (
      category === 'deportista' ||
      category === 'menor' ||
      (age != null && age <= 12)
    ) {
      conditionType = 'deportista'
    } else {
      conditionType = 'socio'
    }
  } else {
    conditionType = 'no_socio'
  }

  let unitPrice = await resolvePrice(
    item.planId,
    conditionType,
    conditionType === 'convenio' ? item.conventionId : null,
  )

  // Jubilado no socio y menor no socio abonan el 50% de la tarifa no socio.
  if (
    !member &&
    conditionType === 'no_socio' &&
    (item.isJubilado || (age != null && age <= 12))
  ) {
    unitPrice = Math.round(unitPrice / 2)
  }

  if (unitPrice < 0) {
    throw new Error(
      'No se puede registrar la venta: tarifa inválida. Revisá Planes y tarifas.',
    )
  }
  if (unitPrice === 0 && conditionType !== 'convenio') {
    throw new Error(
      'No se puede registrar la venta: hay un ítem sin tarifa válida (precio $0). Revisá Planes y tarifas.',
    )
  }

  return { conditionType, unitPrice }
}

/** Resolve a field-entry charge without creating a pool plan or permit. */
async function resolveFieldEntryCharge(item: {
  personId: number
  isJubilado: boolean
  conventionId: number | null
}) {
  const [person] = await db.select().from(people).where(eq(people.id, item.personId))
  if (!person || person.status !== 'activo') throw new Error('Persona inválida o inactiva para el ingreso al campo.')

  const [member] = await db.select({ id: members.id }).from(members).where(eq(members.personId, item.personId))
  if (member) throw new Error('El cobro de ingreso al campo desde No socio solo corresponde a personas no socias.')

  const today = todayISO()
  const eligible = await db
    .select({
      conventionId: conventions.id,
      isFree: conventions.isFree,
      startDate: conventions.startDate,
      endDate: conventions.endDate,
    })
    .from(conventionBeneficiaries)
    .innerJoin(conventions, eq(conventionBeneficiaries.conventionId, conventions.id))
    .where(and(
      eq(conventionBeneficiaries.personId, item.personId),
      eq(conventionBeneficiaries.status, 'activo'),
      eq(conventions.status, 'activo'),
    ))

  const validOnDate = (row: typeof eligible[number]) =>
    (!row.startDate || row.startDate <= today) &&
    (!row.endDate || row.endDate >= today)
  const activeFreeConvention = eligible.find((row) => row.isFree && validOnDate(row))
  const explicitlySelectedConvention = item.conventionId
    ? eligible.find((row) => row.conventionId === item.conventionId)
    : undefined

  if (item.conventionId && (!explicitlySelectedConvention || !validOnDate(explicitlySelectedConvention))) {
    throw new Error('El convenio indicado no está vigente para esta persona.')
  }

  const selectedConvention = explicitlySelectedConvention?.isFree
    ? explicitlySelectedConvention
    : activeFreeConvention ?? explicitlySelectedConvention
  const exempt = !!selectedConvention && selectedConvention.isFree && validOnDate(selectedConvention)

  const age = ageYearsFromBirthDate(person.birthDate)
  if (age == null || age < 0) throw new Error('Para cobrar el ingreso al campo es necesario tener una fecha de nacimiento válida registrada.')
  const category = item.isJubilado ? 'jubilado' : age != null && age <= 12 ? 'menor' : 'mayor'

  const adultPrice = 5000
  const reducedPrice = 2500
  const amount = exempt ? 0 : category === 'mayor' ? adultPrice : reducedPrice

  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error('La tarifa de ingreso al campo no está configurada correctamente.')
  }

  return {
    personId: item.personId,
    conventionId: selectedConvention?.conventionId ?? item.conventionId,
    amount,
    category: exempt ? 'convenio_exento' : category,
    exemptionReason: exempt ? 'convenio_is_free' : null,
  }
}

export const previewFieldEntryCharge = createServerFn({ method: 'POST' })
  .inputValidator(z.object({
    personId: z.number().int().positive(),
    isJubilado: z.boolean().optional().default(false),
    conventionId: z.number().int().positive().nullable().optional(),
  }))
  .handler(async ({ data }) => {
    await requireUser(['admin', 'operador'])
    return resolveFieldEntryCharge({
      personId: data.personId,
      isJubilado: data.isJubilado,
      conventionId: data.conventionId ?? null,
    })
  })

/** Fin del permiso vigente/pendiente más lejano de la persona (pileta). */
async function getLatestRelevantPermitEnd(
  personId: number,
): Promise<string | null> {
  const today = todayISO()
  const rows = await db
    .select({
      endDate: permits.endDate,
      startDate: permits.startDate,
      status: permits.status,
    })
    .from(permits)
    .where(
      and(
        eq(permits.personId, personId),
        ne(permits.status, 'anulado'),
        gte(permits.endDate, today),
      ),
    )
    .orderBy(desc(permits.endDate))
    .limit(1)

  return rows[0]?.endDate ?? null
}

export const createSale = createServerFn({ method: 'POST' })
  .inputValidator(CreateSaleInput)
  .handler(async ({ data }) => {
    const user = await requireUser()
    if (user.role !== 'admin' && user.role !== 'operador') {
      throw new Error('No tenés permisos para registrar ventas.')
    }

    const planIds = [...new Set(data.items.map((i) => i.planId))]
    const planRows = planIds.length
      ? await db.select().from(plans).where(inArray(plans.id, planIds))
      : []
    const planById = new Map(planRows.map((p) => [p.id, p]))
    let total = 0

    const resolvedItems: Array<{
      personId: number
      conditionType: PriceCondition
      conventionId: number | null
      planId: number
      originalUnitPrice: number
      familyDiscountPercent: number
      unitPrice: number
      isSportsParent: boolean
    }> = []

    const sportsParentItems = data.items.filter((item) => item.isSportsParent)
    const sportsParentConfig = sportsParentItems.length ? await readSportsParentPlanConfig() : null
    if (sportsParentItems.length && (!sportsParentConfig?.enabled || !sportsParentConfig.available || !sportsParentConfig.dailyPlan)) {
      throw new Error('El Plan Padre deportista no está habilitado o el Pase diario no está configurado correctamente.')
    }

    for (const item of data.items) {
      if (!planById.has(item.planId)) throw new Error('Plan inválido.')
      let resolved: { conditionType: PriceCondition; unitPrice: number }
      if (item.isSportsParent) {
        if (item.conditionType !== 'no_socio' || item.conventionId || item.planId !== sportsParentConfig!.dailyPlan!.planId) {
          throw new Error('El beneficio Padre deportista solo permite vender el Pase diario a una persona no socia, sin convenio.')
        }
        const [person] = await db.select().from(people).where(eq(people.id, item.personId))
        const [member] = await db.select().from(members).where(eq(members.personId, item.personId))
        if (!person || person.status !== 'activo' || member) {
          throw new Error('El beneficio Padre deportista solo corresponde a personas no socias activas.')
        }
        resolved = { conditionType: 'no_socio', unitPrice: sportsParentConfig!.dailyPlan!.price }
      } else {
        resolved = await resolveSaleUnitPrice({
        personId: item.personId,
        conditionType: item.conditionType,
        conventionId: item.conventionId ?? null,
        planId: item.planId,
        isJubilado: item.isJubilado ?? false,
        })
      }
      const { conditionType, unitPrice } = resolved
      if (unitPrice < 0 || (unitPrice === 0 && conditionType !== 'convenio')) {
        throw new Error('No se puede registrar la venta: hay una tarifa inválida. Revisá Planes y tarifas.')
      }
      resolvedItems.push({
        personId: item.personId,
        conditionType,
        conventionId: item.conventionId ?? null,
        planId: item.planId,
        originalUnitPrice: unitPrice,
        familyDiscountPercent: 0,
        unitPrice,
        isSportsParent: !!item.isSportsParent,
      })
    }

    const discountEligibleItems = resolvedItems
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !item.isSportsParent)
    if (data.applyFamilyDiscount && discountEligibleItems.length >= 3) {
      const discountOrder = discountEligibleItems
        .map(({ item, index }) => ({ index, price: item.originalUnitPrice }))
        .sort((a, b) => b.price - a.price || a.index - b.index)

      discountOrder.forEach(({ index }, position) => {
        if (position < 2) return
        const discountPercent = position === 2 ? 50 : 75
        const item = resolvedItems[index]
        item.familyDiscountPercent = discountPercent
        item.unitPrice = Math.round(item.originalUnitPrice * (100 - discountPercent) / 100)
      })
    }

    total += resolvedItems.reduce((sum, item) => sum + item.unitPrice, 0)

    const fieldPersonIds = data.fieldEntries.map((item) => item.personId)
    if (new Set(fieldPersonIds).size !== fieldPersonIds.length) {
      throw new Error('No podés agregar dos veces el ingreso al campo de la misma persona.')
    }
    const resolvedFieldEntries = []
    for (const item of data.fieldEntries) {
      const charge = await resolveFieldEntryCharge({
        personId: item.personId,
        isJubilado: item.isJubilado ?? false,
        conventionId: item.conventionId ?? null,
      })
      total += charge.amount
      resolvedFieldEntries.push(charge)
    }

    const isFreeSale = total === 0
    if (isFreeSale && data.paymentMethod !== 'sin_cargo') {
      throw new Error('Las operaciones sin cargo deben registrarse con el método Sin cargo.')
    }
    if (!isFreeSale && data.paymentMethod === 'sin_cargo') {
      throw new Error('El método Sin cargo solo puede utilizarse cuando el total es $0.')
    }

    const result = await db.transaction(async (tx) => {
      const [sale] = await tx.insert(sales).values({
        saleNumber: generateSaleNumber(),
        createdByUserId: user.userId,
        totalAmount: total,
        paymentMethod: data.paymentMethod,
        receiptNumber: data.paymentMethod === 'sin_cargo' ? null : data.receiptNumber!.trim(),
        notes: data.notes || null,
      }).returning()

      const insertedItems = resolvedItems.length
        ? await tx.insert(saleItems).values(resolvedItems.map((item) => ({ ...item, saleId: sale.id }))).returning()
        : []

      const insertedFieldCharges = resolvedFieldEntries.length
        ? await tx.insert(fieldEntryCharges).values(resolvedFieldEntries.map((item) => ({ ...item, saleId: sale.id }))).returning()
        : []

      if (!isFreeSale) {
        await tx.insert(payments).values({
          saleId: sale.id,
          amount: total,
          method: data.paymentMethod,
          createdByUserId: user.userId,
        })
      }

      const today = todayISO()
      const permitRows = []
      const queuedEndByPerson = new Map<number, string>()
      for (const item of insertedItems) {
        const plan = planById.get(item.planId)!
        let baseStart = today
        const latestEnd = queuedEndByPerson.get(item.personId) ??
          (await getLatestRelevantPermitEnd(item.personId))
        if (latestEnd && latestEnd >= today) baseStart = dayAfterISO(latestEnd)
        const { startDate, endDate } = computePermitDates(plan, baseStart)
        if (endDate < startDate) {
          throw new Error('El permiso no puede generarse: la fecha de inicio queda después del fin de temporada. Revisá las fechas del plan temporada.')
        }
        queuedEndByPerson.set(item.personId, endDate)
        permitRows.push({
          code: item.conditionType === 'socio' || item.conditionType === 'deportista'
            ? randomCode('SOC')
            : item.conditionType === 'no_socio'
              ? randomCode('NOS')
              : randomCode('NOC'),
          personId: item.personId,
          saleItemId: item.id,
          planId: item.planId,
          conditionType: item.conditionType,
          conventionId: item.conventionId,
          startDate,
          endDate,
        })
      }

      const insertedPermits = permitRows.length
        ? await tx.insert(permits).values(permitRows).returning()
        : []

      // El cobro no registra automáticamente el acceso físico. El check-in
      // se confirma luego desde Control de ingreso, una vez que la persona pasa.
      const createdEntries: typeof entries.$inferSelect[] = []

      await tx.insert(auditLogs).values({
        userId: user.userId,
        action: 'crear_venta',
        entityType: 'sale',
        entityId: String(sale.id),
        details: {
          total,
          itemCount: insertedItems.length,
          paymentMethod: data.paymentMethod,
          fieldEntries: insertedFieldCharges.length,
          fieldEntryExemptions: insertedFieldCharges.filter((row) => row.amount === 0).length,
          familyDiscountApplied: data.applyFamilyDiscount && resolvedItems.some((item) => item.familyDiscountPercent > 0),
          familyDiscountTotal: resolvedItems.reduce((sum, item) => sum + item.originalUnitPrice - item.unitPrice, 0),
          sportsParentItemCount: resolvedItems.filter((item) => item.isSportsParent).length,
        },
      })

      const allPersonIds = [...new Set([
        ...insertedItems.map((item) => item.personId),
        ...insertedFieldCharges.map((item) => item.personId),
      ])]
      const peopleRows = allPersonIds.length
        ? await tx.select().from(people).where(inArray(people.id, allPersonIds))
        : []
      return { sale, insertedItems, insertedPermits, insertedFieldCharges, createdEntries, peopleRows }
    })

    const { sale, insertedItems, insertedPermits, insertedFieldCharges, createdEntries, peopleRows } = result
    const personById = new Map(peopleRows.map((person) => [person.id, person]))
    const planPersonIds = [...new Set(insertedItems.map((item) => item.personId))]
    const planPeopleRows = peopleRows.filter((person) => planPersonIds.includes(person.id))

    const deliveryRows = insertedItems.length
      ? buildSaleEmailDeliveryRows(sale.id, planPeopleRows)
      : []
    let emailDeliveries: Array<typeof saleEmailDeliveries.$inferSelect> = []
    let emailQueueError: string | null = null
    if (deliveryRows.length > 0) {
      const queueResult = await captureEmailQueueCreation(() =>
        db.insert(saleEmailDeliveries).values(deliveryRows).returning(),
      )
      emailDeliveries = queueResult.value ?? []
      if (queueResult.error) {
        emailQueueError = 'La venta y sus permisos quedaron registrados, pero no se pudo preparar la cola de correos. Avisá al administrador para revisar el registro.'
        console.error('[sale-email] No se pudo preparar la cola:', queueResult.error)
      }
    }

    return {
      sale,
      items: insertedItems.map((item) => ({
        ...item,
        person: personById.get(item.personId)!,
        plan: planById.get(item.planId)!,
      })),
      permits: insertedPermits,
      fieldEntryCharges: insertedFieldCharges.map((charge) => ({
        ...charge,
        person: personById.get(charge.personId)!,
      })),
      entries: createdEntries,
      emailDeliveries,
      emailQueueError,
    }
  })

// ============================================================
// LISTAR VENTAS
// ============================================================

export const listSales = createServerFn({ method: 'GET' })
  .inputValidator(
    (data: {
      dateFrom?: string
      dateTo?: string
    }) => data,
  )
  .handler(async ({ data }) => {
    await requireUser()

    const rows = await db
      .select({
        id: sales.id,
        saleNumber: sales.saleNumber,
        createdByUserId: sales.createdByUserId,
        totalAmount: sales.totalAmount,
        paymentMethod: sales.paymentMethod,
        receiptNumber: sales.receiptNumber,
        status: sales.status,
        notes: sales.notes,
        createdAt: sales.createdAt,
        createdByName: users.fullName,
      })
      .from(sales)
      .leftJoin(users, eq(sales.createdByUserId, users.id))
      .orderBy(desc(sales.createdAt))
      .limit(500)

    const closedRows = await db.select({ closureDate: cashClosures.closureDate }).from(cashClosures).where(eq(cashClosures.status, 'cerrada'))
    const closedDates = new Set(closedRows.map((row) => String(row.closureDate).slice(0, 10)))

    const filtered = rows.filter((s) => {
      const day = dateISOArgentina(s.createdAt)
      if (data.dateFrom && day < data.dateFrom) return false
      if (data.dateTo && day > data.dateTo) return false
      return true
    })

    return filtered.slice(0, 200).map((s) => ({
      id: s.id,
      saleNumber: s.saleNumber,
      createdByUserId: s.createdByUserId,
      totalAmount: s.totalAmount,
      paymentMethod: s.paymentMethod,
      receiptNumber: s.receiptNumber,
      status: s.status,
      notes: s.notes,
      createdAt:
        s.createdAt instanceof Date
          ? s.createdAt.toISOString()
          : String(s.createdAt),
      createdByName: s.createdByName ?? 'Usuario',
      cashClosed: closedDates.has(dateISOArgentina(s.createdAt)),
    }))
  })

// ============================================================
// DETALLE DE VENTA
// ============================================================

export const getSaleDetail = createServerFn({ method: 'GET' })
  .inputValidator((data: { saleId: number }) => data)
  .handler(async ({ data }) => {
    await requireUser()

    const [sale] = await db
      .select()
      .from(sales)
      .where(eq(sales.id, data.saleId))

    if (!sale) {
      return null
    }

    const items = await db
      .select({
        item: saleItems,
        person: people,
        plan: plans,
        permit: permits,
      })
      .from(saleItems)
      .innerJoin(
        people,
        eq(saleItems.personId, people.id),
      )
      .innerJoin(
        plans,
        eq(saleItems.planId, plans.id),
      )
      .leftJoin(
        permits,
        eq(permits.saleItemId, saleItems.id),
      )
      .where(eq(saleItems.saleId, sale.id))

    const fieldChargeRows = await db
      .select({
        charge: fieldEntryCharges,
        person: people,
        convention: conventions,
      })
      .from(fieldEntryCharges)
      .innerJoin(people, eq(fieldEntryCharges.personId, people.id))
      .leftJoin(conventions, eq(fieldEntryCharges.conventionId, conventions.id))
      .where(eq(fieldEntryCharges.saleId, sale.id))

    const paymentRows = await db.select().from(payments).where(eq(payments.saleId, sale.id))
    const emailDeliveries = await db.select().from(saleEmailDeliveries).where(eq(saleEmailDeliveries.saleId, sale.id)).orderBy(saleEmailDeliveries.id)
    const paymentMethodCorrections = await db
      .select({ log: auditLogs, userName: users.fullName })
      .from(auditLogs)
      .leftJoin(users, eq(auditLogs.userId, users.id))
      .where(and(
        eq(auditLogs.entityType, 'sale'),
        eq(auditLogs.entityId, String(sale.id)),
        eq(auditLogs.action, 'corregir_medio_pago'),
      ))
      .orderBy(desc(auditLogs.createdAt))
    const [creator] = await db.select({ fullName: users.fullName }).from(users).where(eq(users.id, sale.createdByUserId))
    const [voider] = sale.voidedByUserId
      ? await db.select({ fullName: users.fullName }).from(users).where(eq(users.id, sale.voidedByUserId))
      : []

    return {
      sale,
      items,
      fieldEntryCharges: fieldChargeRows,
      payments: paymentRows,
      emailDeliveries,
      paymentMethodCorrections,
      createdByName: creator?.fullName ?? 'Usuario',
      voidedByName: voider?.fullName ?? null,
    }
  })

// ============================================================
// CORREGIR MEDIO DE PAGO
// ============================================================

export const correctSalePaymentMethod = createServerFn({ method: 'POST' })
  .inputValidator(z.object({
    saleId: z.number().int().positive(),
    paymentMethod: z.enum(['efectivo', 'transferencia', 'mercadopago', 'tarjeta', 'otro']),
    reason: z.string().trim().min(5, 'Indicá el motivo de la corrección.').max(1000),
  }))
  .handler(async ({ data }) => {
    const user = await requireUser()
    if (user.role !== 'admin' && user.role !== 'operador') {
      throw new Error('No tenés permisos para corregir medios de pago.')
    }

    await db.transaction(async (tx) => {
      const [sale] = await tx.select().from(sales).where(eq(sales.id, data.saleId))
      if (!sale) throw new Error('La venta no existe.')
      if (sale.status === 'anulada') throw new Error('No se puede corregir una venta anulada.')
      if (sale.totalAmount <= 0 || sale.paymentMethod === 'sin_cargo') {
        throw new Error('Esta venta no tiene un pago que pueda corregirse.')
      }
      if (user.role !== 'admin' && sale.createdByUserId !== user.userId) {
        throw new Error('Solo podés corregir el medio de pago de las ventas que registraste.')
      }
      if (sale.paymentMethod === data.paymentMethod) {
        throw new Error('La venta ya tiene seleccionado ese medio de pago.')
      }

      const confirmedPayments = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(and(eq(payments.saleId, sale.id), eq(payments.status, 'confirmado')))
      if (confirmedPayments.length === 0) {
        throw new Error('No se encontró un pago confirmado para esta venta.')
      }

      await tx.update(sales)
        .set({ paymentMethod: data.paymentMethod })
        .where(eq(sales.id, sale.id))
      await tx.update(payments)
        .set({ method: data.paymentMethod })
        .where(and(eq(payments.saleId, sale.id), eq(payments.status, 'confirmado')))

      await tx.insert(auditLogs).values({
        userId: user.userId,
        action: 'corregir_medio_pago',
        entityType: 'sale',
        entityId: String(sale.id),
        details: {
          saleNumber: sale.saleNumber,
          amount: sale.totalAmount,
          previousPaymentMethod: sale.paymentMethod,
          newPaymentMethod: data.paymentMethod,
          reason: data.reason.trim(),
        },
      })
    })

    return { ok: true }
  })

// ============================================================
// ANULAR VENTA
// ============================================================

export const voidSale = createServerFn({ method: 'POST' })
  .inputValidator(z.object({
    saleId: z.number(),
    reason: z.enum(['error_importe', 'error_periodo', 'error_persona', 'venta_duplicada', 'error_categoria_convenio', 'otro']),
    notes: z.string().max(1000).optional().nullable(),
  }).superRefine((data, ctx) => {
    if (data.reason === 'otro' && !data.notes?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Explicá el motivo cuando seleccionás «Otro».', path: ['notes'] })
    }
  }))
  .handler(async ({ data }) => {
    const user = await requireUser()

    await db.transaction(async (tx) => {
      const [sale] = await tx.select().from(sales).where(eq(sales.id, data.saleId))
      if (!sale) throw new Error('La venta no existe.')
      if (sale.status === 'anulada') throw new Error('Esta venta ya está anulada.')

      if (user.role !== 'admin' && sale.createdByUserId !== user.userId) {
        throw new Error('Solo podés anular las ventas que registraste.')
      }

      const saleDate = dateISOArgentina(sale.createdAt)
      const [closure] = await tx.select().from(cashClosures).where(eq(cashClosures.closureDate, saleDate))
      if (closure?.status === 'cerrada') {
        throw new Error('No se puede anular esta venta porque la caja de ese día ya está cerrada.')
      }

      const now = new Date()
      await tx.update(sales).set({
        status: 'anulada',
        voidReason: data.reason,
        voidNotes: data.notes?.trim() || null,
        voidedAt: now,
        voidedByUserId: user.userId,
      }).where(eq(sales.id, sale.id))

      await tx.update(payments).set({ status: 'anulado' }).where(eq(payments.saleId, sale.id))

      const itemRows = await tx.select({ id: saleItems.id }).from(saleItems).where(eq(saleItems.saleId, sale.id))
      const itemIds = itemRows.map((row) => row.id)
      if (itemIds.length) {
        await tx.update(permits).set({ status: 'anulado' }).where(inArray(permits.saleItemId, itemIds))
      }
      const fieldChargeRows = await tx
        .select({ id: fieldEntryCharges.id, amount: fieldEntryCharges.amount })
        .from(fieldEntryCharges)
        .where(eq(fieldEntryCharges.saleId, sale.id))

      // Los ingresos ya registrados se conservan como hechos históricos.
      await tx.insert(auditLogs).values({
        userId: user.userId,
        action: 'anular_venta',
        entityType: 'sale',
        entityId: String(sale.id),
        details: {
          saleNumber: sale.saleNumber,
          amount: sale.totalAmount,
          paymentMethod: sale.paymentMethod,
          reason: data.reason,
          notes: data.notes?.trim() || null,
          permitsVoided: itemIds.length,
          fieldEntries: fieldChargeRows.length,
          fieldEntryCharges: fieldChargeRows.reduce((sum, row) => sum + row.amount, 0),
        },
      })
    })

    return { ok: true }
  })

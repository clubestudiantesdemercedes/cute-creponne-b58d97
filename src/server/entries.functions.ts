import { createServerFn } from '@tanstack/react-start'
import {
  eq,
  desc,
  and,
  gte,
  lte,
  isNull,
  ne,
  sql,
} from 'drizzle-orm'
import { z } from 'zod'
import {
  permits,
  people,
  plans,
  entries,
  fieldEntryCharges,
  conventions,
  sales,
  auditLogs,
} from '../../db/schema'
import { requireUser } from './auth.server'
import { computeLiveStatus } from '@/lib/permit-status'
import { todayISO } from '@/lib/format'

// ============================================================
// TIPOS
// ============================================================

type EntryType = 'campo_deportes' | 'pileta'



// ============================================================
// INPUT
// ============================================================

const RegisterEntryInput = z.object({
  // QR de un permiso
  code: z.string().optional(),

  // Búsqueda manual por persona
  personId: z.number().optional(),

  method: z.enum(['qr', 'manual']),

  // Campo de deportes o pileta
  entryType: z.enum([
    'campo_deportes',
    'pileta',
  ]),

  // Permite registrar aunque exista un ingreso reciente
  force: z.boolean().optional().default(false),
})

// ============================================================
// REGISTRAR INGRESO
// ============================================================

export const registerEntry = createServerFn({
  method: 'POST',
})
  .inputValidator(RegisterEntryInput)
  .handler(async ({ data }) => {
    const {
      lastEntryFor,
      findPermitByCode,
      findActivePermitForPerson,
    } = await import('./entries.helpers.server')

    const { db } = await import('./db.server')

    const user = await requireUser(['admin', 'operador', 'guardavidas'])

    if (user.role === 'guardavidas' && data.entryType !== 'pileta') {
      throw new Error('El perfil Guardavidas solo puede registrar ingresos a pileta.')
    }

    if (data.entryType === 'campo_deportes') {
      throw new Error('El ingreso al campo debe registrarse desde Ventas → No socio para controlar el cobro, el recibo y las exenciones por convenio.')
    }

    if (
      ![
        'admin',
        'operador',
        'guardavidas',
      ].includes(user.role)
    ) {
      throw new Error(
        'No tenés permisos para registrar ingresos.',
      )
    }

    if (!data.code && !data.personId) {
      throw new Error(
        'Tenés que indicar un código QR o una persona.',
      )
    }

    // ==========================================================
    // CASO 1: INGRESO AL CAMPO DE DEPORTES
    // ==========================================================
    //
    // El campo NO necesita permiso.
    //
    // Si viene personId:
    //     buscamos directamente la persona.
    //
    // Si viene code:
    //     usamos el QR para identificar a la persona,
    //     pero NO validamos la vigencia del permiso.
    // ==========================================================

    if (data.entryType === 'campo_deportes') {
      let person

      if (data.personId) {
        const [row] = await db
          .select()
          .from(people)
          .where(eq(people.id, data.personId))

        person = row
      } else if (data.code) {
        const permitRow = await findPermitByCode(
          data.code,
        )

        if (!permitRow) {
          return {
            authorized: false as const,
            reason: 'no_person' as const,
          }
        }

        person = permitRow.person
      }

      if (!person) {
        return {
          authorized: false as const,
          reason: 'no_person' as const,
        }
      }

      // --------------------------------------------------------
      // Verificar estado de la persona
      // --------------------------------------------------------

      if (person.status !== 'activo') {
        return {
          authorized: false as const,
          reason: 'person_inactive' as const,
          person,
        }
      }

      // --------------------------------------------------------
      // Evitar duplicados
      // --------------------------------------------------------

      const last = await lastEntryFor(person.id, 'campo_deportes')
      if (last && !data.force) {
        const lastDay = last.occurredAt instanceof Date
          ? last.occurredAt.toISOString().slice(0, 10)
          : String(last.occurredAt).slice(0, 10)
        const todayDay = new Date().toISOString().slice(0, 10)
        if (lastDay === todayDay) {
          const minutesAgo = Math.round((Date.now() - new Date(last.occurredAt).getTime()) / 60000)
          return {
            authorized: false as const,
            reason: 'duplicate' as const,
            minutesAgo,
            person,
            entryType: 'campo_deportes' as const,
          }
        }
      }

    // Registrar ingreso
      // --------------------------------------------------------
      //
      // permitId = null
      //
      // porque el campo de deportes no necesita permiso.
      // --------------------------------------------------------

      const [entry] = await db
        .insert(entries)
        .values({
          personId: person.id,
          permitId: null,
          checkedInByUserId: user.userId,
          method: data.method,
          entryType: 'campo_deportes',
        })
        .returning()

      await db.insert(auditLogs).values({
        userId: user.userId,
        action: 'registrar_ingreso',
        entityType: 'entry',
        entityId: String(entry.id),
        details: {
          personId: person.id,
          method: data.method,
          entryType: 'campo_deportes',
        },
      })

      return {
        authorized: true as const,
        person,
        permit: null,
        plan: null,
        entry,
      }
    }

    // ==========================================================
    // CASO 2: INGRESO A PILETA
    // ==========================================================
    //
    // La pileta SI necesita un permiso vigente.
    // ==========================================================

    let permitRow

    // ----------------------------------------------------------
    // Buscar por QR
    // ----------------------------------------------------------

    if (data.code) {
      permitRow = await findPermitByCode(
        data.code,
      )
    }

    // ----------------------------------------------------------
    // Buscar por persona
    // ----------------------------------------------------------

    if (!permitRow && data.personId) {
      permitRow = await findActivePermitForPerson(
        data.personId,
      )
    }

    // ----------------------------------------------------------
    // No existe permiso
    // ----------------------------------------------------------

    if (!permitRow) {
      return {
        authorized: false as const,
        reason: 'no_permit' as const,
      }
    }

    // ----------------------------------------------------------
    // Verificar estado de la persona
    // ----------------------------------------------------------

    if (permitRow.person.status !== 'activo') {
      return {
        authorized: false as const,
        reason: 'person_inactive' as const,
        person: user.role === 'guardavidas' ? { id: permitRow.person.id, firstName: permitRow.person.firstName, lastName: permitRow.person.lastName, dni: permitRow.person.dni } : permitRow.person,
        permit: user.role === 'guardavidas' ? { id: permitRow.permit.id, endDate: permitRow.permit.endDate } : permitRow.permit,
        plan: user.role === 'guardavidas' ? { name: permitRow.plan.name } : permitRow.plan,
      }
    }

    // ----------------------------------------------------------
    // Verificar vigencia del permiso
    // ----------------------------------------------------------

    const liveStatus = computeLiveStatus(
      permitRow.permit,
    )

    if (liveStatus !== 'activo') {
      return {
        authorized: false as const,

        reason:
          liveStatus === 'vencido'
            ? ('expired' as const)
            : liveStatus === 'pendiente'
              ? ('not_valid_yet' as const)
              : ('cancelled' as const),

        person: user.role === 'guardavidas' ? { id: permitRow.person.id, firstName: permitRow.person.firstName, lastName: permitRow.person.lastName, dni: permitRow.person.dni } : permitRow.person,
        permit: user.role === 'guardavidas' ? { id: permitRow.permit.id, endDate: permitRow.permit.endDate } : permitRow.permit,
        plan: user.role === 'guardavidas' ? { name: permitRow.plan.name } : permitRow.plan,
      }
    }

    // ----------------------------------------------------------
    // Evitar ingresos duplicados
    // ----------------------------------------------------------

    const last = await lastEntryFor(permitRow.person.id, 'pileta')
    if (last && !data.force) {
      const lastDay = last.occurredAt instanceof Date
        ? last.occurredAt.toISOString().slice(0, 10)
        : String(last.occurredAt).slice(0, 10)
      const todayDay = new Date().toISOString().slice(0, 10)
      if (lastDay === todayDay) {
        const minutesAgo = Math.round((Date.now() - new Date(last.occurredAt).getTime()) / 60000)
        return {
          authorized: false as const,
          reason: 'duplicate' as const,
          minutesAgo,
          person: user.role === 'guardavidas' ? { id: permitRow.person.id, firstName: permitRow.person.firstName, lastName: permitRow.person.lastName, dni: permitRow.person.dni } : permitRow.person,
          permit: user.role === 'guardavidas' ? { id: permitRow.permit.id, endDate: permitRow.permit.endDate } : permitRow.permit,
          plan: user.role === 'guardavidas' ? { name: permitRow.plan.name } : permitRow.plan,
        }
      }
    }

    // Registrar ingreso a pileta
    // ----------------------------------------------------------

    const [entry] = await db
      .insert(entries)
      .values({
        personId: permitRow.person.id,
        permitId: permitRow.permit.id,
        checkedInByUserId: user.userId,
        method: data.method,
        entryType: 'pileta',
      })
      .returning()

    // ----------------------------------------------------------
    // Auditoría
    // ----------------------------------------------------------

    await db.insert(auditLogs).values({
      userId: user.userId,
      action: 'registrar_ingreso',
      entityType: 'entry',
      entityId: String(entry.id),
      details: {
        personId: permitRow.person.id,
        permitId: permitRow.permit.id,
        method: data.method,
        entryType: 'pileta',
      },
    })

    return {
      authorized: true as const,
      person: user.role === 'guardavidas' ? { id: permitRow.person.id, firstName: permitRow.person.firstName, lastName: permitRow.person.lastName, dni: permitRow.person.dni } : permitRow.person,
      permit: user.role === 'guardavidas' ? { id: permitRow.permit.id, endDate: permitRow.permit.endDate } : permitRow.permit,
      plan: user.role === 'guardavidas' ? { name: permitRow.plan.name } : permitRow.plan,
      entry,
    }
  })

// ============================================================
// LISTAR INGRESOS
// ============================================================

export const listEntries = createServerFn({
  method: 'GET',
})
  .inputValidator(
    (data: {
      dateFrom?: string
      dateTo?: string
    }) => data,
  )
  .handler(async ({ data }) => {
    const { db } = await import('./db.server')

    await requireUser()

    const rows = await db
      .select({
        entry: entries,
        person: people,
        permit: permits,
        plan: plans,
        fieldCharge: fieldEntryCharges,
        convention: conventions,
      })
      .from(entries)
      .innerJoin(people, eq(entries.personId, people.id))
      .leftJoin(permits, eq(entries.permitId, permits.id))
      .leftJoin(plans, eq(permits.planId, plans.id))
      .leftJoin(fieldEntryCharges, eq(entries.fieldEntryChargeId, fieldEntryCharges.id))
      .leftJoin(conventions, eq(fieldEntryCharges.conventionId, conventions.id))
      .orderBy(desc(entries.occurredAt))
      .limit(500)

    const filtered = rows.filter((r) => {
      const day =
        r.entry.occurredAt instanceof Date
          ? r.entry.occurredAt.toISOString().slice(0, 10)
          : String(r.entry.occurredAt).slice(0, 10)
      if (data.dateFrom && day < data.dateFrom) return false
      if (data.dateTo && day > data.dateTo) return false
      return true
    })

    return filtered.slice(0, 300).map((r) => ({
      entry: {
        id: r.entry.id,
        personId: r.entry.personId,
        permitId: r.entry.permitId,
        method: r.entry.method,
        entryType: r.entry.entryType,
        occurredAt:
          r.entry.occurredAt instanceof Date
            ? r.entry.occurredAt.toISOString()
            : String(r.entry.occurredAt),
      },
      person: {
        id: r.person.id,
        firstName: r.person.firstName,
        lastName: r.person.lastName,
        dni: r.person.dni,
      },
      permit: r.permit
        ? {
            id: r.permit.id,
            code: r.permit.code,
          }
        : null,
      plan: r.plan
        ? {
            id: r.plan.id,
            name: r.plan.name,
          }
        : null,
      fieldEntryCharge: r.fieldCharge
        ? {
            amount: r.fieldCharge.amount,
            category: r.fieldCharge.category,
            exemptionReason: r.fieldCharge.exemptionReason,
            conventionName: r.convention?.name ?? null,
          }
        : null,
    }))
  })

// ============================================================
// INGRESOS AL CAMPO PENDIENTES DE CHECK-IN
// ============================================================

export const listPendingFieldEntryCharges = createServerFn({ method: 'GET' })
  .handler(async () => {
    const { db } = await import('./db.server')
    await requireUser(['admin', 'operador'])
    const rows = await db
      .select({
        charge: fieldEntryCharges,
        sale: sales,
        person: people,
        convention: conventions,
      })
      .from(fieldEntryCharges)
      .innerJoin(sales, eq(fieldEntryCharges.saleId, sales.id))
      .innerJoin(people, eq(fieldEntryCharges.personId, people.id))
      .leftJoin(conventions, eq(fieldEntryCharges.conventionId, conventions.id))
      .leftJoin(entries, eq(entries.fieldEntryChargeId, fieldEntryCharges.id))
      .where(and(isNull(entries.id), ne(sales.status, 'anulada')))
      .orderBy(desc(fieldEntryCharges.createdAt))
      .limit(200)

    return rows.map((row) => ({
      charge: row.charge,
      sale: { id: row.sale.id, saleNumber: row.sale.saleNumber, status: row.sale.status, paymentMethod: row.sale.paymentMethod },
      person: { id: row.person.id, firstName: row.person.firstName, lastName: row.person.lastName, dni: row.person.dni, status: row.person.status },
      convention: row.convention ? { id: row.convention.id, name: row.convention.name } : null,
    }))
  })

// ============================================================
// CONFIRMAR INGRESO FÍSICO AL CAMPO
// ============================================================

export const registerFieldEntryCheckIn = createServerFn({ method: 'POST' })
  .inputValidator(z.object({ chargeId: z.number().int().positive() }))
  .handler(async ({ data }) => {
    const { db } = await import('./db.server')
    const user = await requireUser(['admin', 'operador'])
    const today = todayISO()
    const dayStart = new Date(today + 'T00:00:00-03:00')
    const dayEnd = new Date(today + 'T23:59:59.999-03:00')

    try {
      return await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ charge: fieldEntryCharges, sale: sales, person: people })
          .from(fieldEntryCharges)
          .innerJoin(sales, eq(fieldEntryCharges.saleId, sales.id))
          .innerJoin(people, eq(fieldEntryCharges.personId, people.id))
          .where(eq(fieldEntryCharges.id, data.chargeId))
        if (!row || row.sale.status === 'anulada') throw new Error('El cobro no existe o la venta fue anulada.')
        if (row.person.status !== 'activo') throw new Error('La persona está inactiva y no puede ingresar.')
        // Serializa check-ins de la misma persona para evitar dos accesos
        // simultáneos con cobros diferentes en el mismo día.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${row.person.id})`)
        const [alreadyUsed] = await tx.select({ id: entries.id }).from(entries).where(eq(entries.fieldEntryChargeId, data.chargeId)).limit(1)
        if (alreadyUsed) throw new Error('Este ingreso ya fue confirmado anteriormente.')
        const [alreadyEnteredToday] = await tx.select({ id: entries.id }).from(entries).where(and(
          eq(entries.personId, row.person.id),
          eq(entries.entryType, 'campo_deportes'),
          gte(entries.occurredAt, dayStart),
          lte(entries.occurredAt, dayEnd),
        )).limit(1)
        if (alreadyEnteredToday) throw new Error('Esta persona ya tiene registrado un ingreso al campo hoy.')
        const [entry] = await tx.insert(entries).values({
          personId: row.person.id,
          permitId: null,
          fieldEntryChargeId: row.charge.id,
          checkedInByUserId: user.userId,
          method: 'manual',
          entryType: 'campo_deportes',
        }).returning()
        await tx.insert(auditLogs).values({
          userId: user.userId,
          action: 'registrar_ingreso',
          entityType: 'entry',
          entityId: String(entry.id),
          details: { personId: row.person.id, fieldEntryChargeId: row.charge.id, saleId: row.sale.id, entryType: 'campo_deportes', method: 'manual' },
        })
        return { ok: true as const, entry }
      })
    } catch (error) {
      if (error instanceof Error && /unique|duplicate/i.test(error.message)) {
        throw new Error('Este cobro ya fue utilizado para registrar un ingreso.')
      }
      throw error
    }
  })

import { createServerFn } from '@tanstack/react-start'
import { ne, eq } from 'drizzle-orm'
import { db } from './db.server'
import { sales, saleItems, entries, permits, people, members, plans } from '../../db/schema'
import { requireUser } from './auth.server'
import { todayISO } from '@/lib/format'

/** Estado en vivo del permiso (local al dashboard para evitar dependencias circulares). */
function computeLiveStatus(permit: {
  status: string
  startDate: string
  endDate: string
}): 'activo' | 'vencido' | 'pendiente' | 'anulado' {
  if (permit.status === 'anulado') return 'anulado'
  const today = todayISO()
  if (permit.endDate < today) return 'vencido'
  if (permit.startDate > today) return 'pendiente'
  return 'activo'
}

/** Normaliza un timestamp de la DB a YYYY-MM-DD (Argentina-friendly). */
function toDateISO(value: unknown): string {
  if (!value) return ''
  if (value instanceof Date) {
    // Usamos la fecha UTC del instante; para el club alcanza comparar el día.
    return value.toISOString().slice(0, 10)
  }
  const s = String(value)
  // "2026-08-21T15:00:00.000Z" o "2026-08-21 15:00:00"
  return s.slice(0, 10)
}

export const getDashboardStats = createServerFn({ method: 'GET' }).handler(async () => {
  const user = await requireUser(['admin', 'operador', 'guardavidas'])
  const today = todayISO()

  // Solo campos necesarios y serializables (sin devolver filas crudas con Date).
  const permitRows = await db
    .select({
      personId: permits.personId,
      status: permits.status,
      startDate: permits.startDate,
      endDate: permits.endDate,
      personStatus: people.status,
      memberStatus: members.memberStatus,
    })
    .from(permits)
    .innerJoin(people, eq(permits.personId, people.id))
    .leftJoin(members, eq(members.personId, people.id))
    .where(ne(permits.status, 'anulado'))

  // Contar personas únicas, no permisos: una persona puede tener varios permisos.
  const activePermits = permitRows.filter(
    (p) => p.personStatus === 'activo' && computeLiveStatus(p) === 'activo',
  )
  const enabledPeople = new Set(activePermits.map((p) => p.personId))
  const enabledMembers = new Set(
    activePermits.filter((p) => p.memberStatus === 'activo').map((p) => p.personId),
  )
  const enabledNonMembers = new Set(
    activePermits.filter((p) => p.memberStatus !== 'activo').map((p) => p.personId),
  )

  // No filtramos por Date en SQL (rompe con netlify-db). Traemos montos/fechas y filtramos en JS.
  const allSales = user.role === 'guardavidas' ? [] : await db
    .select({
      totalAmount: sales.totalAmount,
      status: sales.status,
      createdAt: sales.createdAt,
    })
    .from(sales)

  const salesToday = allSales.filter((s) => {
    if (s.status === 'anulada') return false
    return toDateISO(s.createdAt) === today
  })

  const allEntries = await db
    .select({
      occurredAt: entries.occurredAt,
      entryType: entries.entryType,
    })
    .from(entries)

  const entriesToday = allEntries.filter(
    (e) => e.entryType === 'pileta' && toDateISO(e.occurredAt) === today,
  )

  const recaudacionHoy = salesToday.reduce((acc, s) => acc + (s.totalAmount ?? 0), 0)

  // Solo números/strings: siempre serializable para TanStack Start.
    return {
      role: user.role,
      personasHabilitadas: enabledPeople.size,
      socios: enabledMembers.size,
      noSocios: enabledNonMembers.size,
      ventasHoy: salesToday.length,
      ingresosHoy: entriesToday.length,
      recaudacionHoy,
    }
})
export const getDashboardActivePlans = createServerFn({ method: 'GET' }).handler(async () => {
  await requireUser(['operador', 'guardavidas', 'admin'])
  const rows = await db.select({ personId: people.id, firstName: people.firstName, lastName: people.lastName, planName: plans.name, endDate: permits.endDate, status: permits.status, startDate: permits.startDate, personStatus: people.status }).from(permits).innerJoin(people, eq(permits.personId, people.id)).innerJoin(plans, eq(permits.planId, plans.id)).where(ne(permits.status, 'anulado'))
  return rows.filter((r) => r.personStatus === 'activo' && computeLiveStatus(r) === 'activo').sort((a, b) => a.endDate.localeCompare(b.endDate) || a.lastName.localeCompare(b.lastName, 'es', { sensitivity: 'base' }) || a.firstName.localeCompare(b.firstName, 'es', { sensitivity: 'base' }) || a.planName.localeCompare(b.planName, 'es', { sensitivity: 'base' }))
})

export const getDashboardEnabledPeople = createServerFn({ method: 'GET' }).handler(async () => {
  await requireUser(['admin', 'operador', 'guardavidas'])
  const rows = await db.select({ personId: people.id, firstName: people.firstName, lastName: people.lastName, personStatus: people.status, permitStatus: permits.status, startDate: permits.startDate, endDate: permits.endDate }).from(permits).innerJoin(people, eq(permits.personId, people.id)).where(ne(permits.status, 'anulado'))
  const unique = new Map<number, { personId: number; firstName: string; lastName: string }>()
  for (const r of rows) if (r.personStatus === 'activo' && computeLiveStatus({ status: r.permitStatus, startDate: r.startDate, endDate: r.endDate }) === 'activo') unique.set(r.personId, { personId: r.personId, firstName: r.firstName, lastName: r.lastName })
  return [...unique.values()].sort((a, b) => a.lastName.localeCompare(b.lastName, 'es', { sensitivity: 'base' }) || a.firstName.localeCompare(b.firstName, 'es', { sensitivity: 'base' }))
})

export const getDashboardSalesToday = createServerFn({ method: 'GET' }).handler(async () => {
  await requireUser(['admin', 'operador'])
  const today = todayISO()
  const rows = await db.select({ saleId: sales.id, createdAt: sales.createdAt, status: sales.status, paymentMethod: sales.paymentMethod, firstName: people.firstName, lastName: people.lastName, planName: plans.name, amount: saleItems.unitPrice }).from(sales).innerJoin(saleItems, eq(saleItems.saleId, sales.id)).innerJoin(people, eq(saleItems.personId, people.id)).innerJoin(plans, eq(saleItems.planId, plans.id))
  return rows.filter((r) => r.status !== 'anulada' && toDateISO(r.createdAt) === today).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map((r) => ({ saleId: r.saleId, firstName: r.firstName, lastName: r.lastName, planName: r.planName, amount: r.amount, paymentMethod: r.paymentMethod }))
})
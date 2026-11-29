import { createServerFn } from '@tanstack/react-start'
import { ne, eq } from 'drizzle-orm'
import { db } from './db.server'
import { sales, entries, permits, people, members } from '../../db/schema'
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
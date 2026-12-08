import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { eq, and } from 'drizzle-orm'
import { db } from './db.server'
import { people, members, conventionBeneficiaries, conventions, auditLogs } from '../../db/schema'
import { requireUser } from './auth.server'

const ImportRow = z.object({
  memberNumber: z.string().min(1),
  memberSince: z.string().min(1),
  dni: z.string().min(6),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  birthDate: z.string().optional().nullable(),
  phone: z.string().optional().nullable(),
  email: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  status: z.enum(['activo', 'inactivo']).default('activo'),
  category: z.enum(['general', 'deportista', 'menor']).default('general'),
})
export type ImportRowT = z.infer<typeof ImportRow>

function normalizeDni(dni: string) {
  return dni.replace(/\D/g, '')
}

const MONTHS_ES: Record<string, string> = {
  ene: '01',
  enero: '01',
  feb: '02',
  febrero: '02',
  mar: '03',
  marzo: '03',
  abr: '04',
  abril: '04',
  may: '05',
  mayo: '05',
  jun: '06',
  junio: '06',
  jul: '07',
  julio: '07',
  ago: '08',
  agosto: '08',
  sep: '09',
  sept: '09',
  septiembre: '09',
  set: '09',
  setiembre: '09',
  oct: '10',
  octubre: '10',
  nov: '11',
  noviembre: '11',
  dic: '12',
  diciembre: '12',
}

/** Devuelve YYYY-MM-DD o null si no se puede interpretar. */
function normalizeBirthDate(
  value: string | null | undefined,
): string | null {
  if (!value) return null
  const raw = String(value).trim()
  if (!raw) return null

  // Ya es ISO: 1990-08-14
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw

  // 14/08/1990 o 14-08-1990 o 14.08.1990
  let m = raw.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/)
  if (m) {
    let day = m[1].padStart(2, '0')
    let month = m[2].padStart(2, '0')
    let year = m[3]
    if (year.length === 2) {
      const n = parseInt(year, 10)
      year = n <= 30 ? `20${year.padStart(2, '0')}` : `19${year.padStart(2, '0')}`
    }
    return `${year}-${month}-${day}`
  }

  // 14-ago-90 / 14-ago-1990 / 14 ago 1990
  m = raw.match(
    /^(\d{1,2})[\s\-\/.]+([a-zA-Záéíóúñ]+)[\s\-\/.]+(\d{2,4})$/i,
  )
  if (m) {
    const day = m[1].padStart(2, '0')
    const monKey = m[2]
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
    const month = MONTHS_ES[monKey]
    if (!month) return null
    let year = m[3]
    if (year.length === 2) {
      const n = parseInt(year, 10)
      year = n <= 30 ? `20${year.padStart(2, '0')}` : `19${year.padStart(2, '0')}`
    }
    return `${year}-${month}-${day}`
  }

  return null
}

const HEADER_ALIASES: Record<string, keyof ImportRowT> = {
  socio: 'memberNumber',
  alta: 'memberSince',
  fechaalta: 'memberSince',
  altasocio: 'memberSince',
  fechaaltasocio: 'memberSince',
  numerosocio: 'memberNumber',
  nsocio: 'memberNumber',
  dni: 'dni',
  nombre: 'firstName',
  apellido: 'lastName',
  fechanacimiento: 'birthDate',
  nacimiento: 'birthDate',
  telefono: 'phone',
  email: 'email',
  correo: 'email',
  domicilio: 'address',
  direccion: 'address',
  estado: 'status',
  categoria: 'category',
  category: 'category',
  tipodesocio: 'category',
  tiposocio: 'category',
}

function slug(s: string) {
  return s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let cur: string[] = []
  let field = ''
  let inQuotes = false
  // Elegir el separador usando únicamente la primera línea (encabezados).
  // No mirar todo el archivo: los domicilios pueden contener comas, por ejemplo "KM 103,5".
  const firstLine = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? ''
  const semicolonCount = (firstLine.match(/;/g) ?? []).length
  const commaCount = (firstLine.match(/,/g) ?? []).length
  const delimiter = semicolonCount >= commaCount ? ';' : ','
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += c
      }
    } else if (c === '"') {
      inQuotes = true
    } else if (c === delimiter) {
      cur.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      cur.push(field)
      rows.push(cur)
      cur = []
      field = ''
    } else {
      field += c
    }
  }
  if (field.length || cur.length) {
    cur.push(field)
    rows.push(cur)
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ''))
}



// ============================================================
// ACTUALIZACIÓN EXCEPCIONAL DE FECHAS DE NACIMIENTO (SOLO ADMIN)
// No crea personas ni socios y solo modifica people.birth_date.
// ============================================================

type BirthDateImportRow = {
  dni: string
  birthDate: string
  firstName: string
  lastName: string
  currentBirthDate: string | null
  status: 'actualizar' | 'sin_cambios' | 'fecha_vacia' | 'no_encontrado' | 'error'
  message: string
}

function normalizeImportBirthDate(value: string | null | undefined): string | null {
  if (!value?.trim()) return null
  const raw = value.trim()
  // Número de serie de Excel (sistema de fechas 1900).
  if (/^\d{1,5}(?:\.0+)?$/.test(raw)) {
    const serial = Number(raw)
    if (serial < 1 || serial > 100000) return null
    const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000)
    return date.toISOString().slice(0, 10)
  }
  return normalizeBirthDate(raw)
}

function isValidBirthDate(value: string): boolean {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return false
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  const today = new Date()
  const todayIso = today.toISOString().slice(0, 10)
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    year >= 1900 &&
    value <= todayIso
}

async function buildBirthDateImportPreview(csv: string): Promise<BirthDateImportRow[]> {
  const rows = parseCsv(csv)
  if (rows.length < 2) throw new Error('El archivo debe incluir encabezados y al menos una fila.')
  const headers = rows[0].map(slug)
  const dniIndex = headers.findIndex((h) => ['dni', 'documento', 'numerodocumento'].includes(h))
  const birthIndex = headers.findIndex((h) => ['fechanacimiento', 'nacimiento', 'fechanac', 'birthdate'].includes(h))
  if (dniIndex < 0 || birthIndex < 0) {
    throw new Error('No se encontraron las columnas requeridas. Usá los encabezados DNI y Fecha nacimiento.')
  }

  const allMembers = await db
    .select({ dni: people.dni, firstName: people.firstName, lastName: people.lastName, birthDate: people.birthDate })
    .from(members)
    .innerJoin(people, eq(members.personId, people.id))
  const byDni = new Map(allMembers.map((person) => [normalizeDni(person.dni), person]))
  const seen = new Set<string>()

  return rows.slice(1).map((raw): BirthDateImportRow => {
    const dniRaw = raw[dniIndex]?.trim() ?? ''
    const dni = normalizeDni(dniRaw)
    const dateRaw = raw[birthIndex]?.trim() ?? ''
    if (!dni || dni.length < 6) {
      return { dni: dniRaw, birthDate: dateRaw, firstName: '', lastName: '', currentBirthDate: null, status: 'error', message: 'DNI vacío o inválido.' }
    }
    if (seen.has(dni)) {
      return { dni, birthDate: dateRaw, firstName: '', lastName: '', currentBirthDate: null, status: 'error', message: 'DNI repetido en el archivo.' }
    }
    seen.add(dni)
    const person = byDni.get(dni)
    if (!person) {
      return { dni, birthDate: dateRaw, firstName: '', lastName: '', currentBirthDate: null, status: 'no_encontrado', message: 'No se encontró un socio con ese DNI.' }
    }
    if (!dateRaw) {
      return { dni, birthDate: '', firstName: person.firstName, lastName: person.lastName, currentBirthDate: person.birthDate, status: 'fecha_vacia', message: 'Sin fecha: se omite, no se modifica.' }
    }
    const normalized = normalizeImportBirthDate(dateRaw)
    if (!normalized || !isValidBirthDate(normalized)) {
      return { dni, birthDate: dateRaw, firstName: person.firstName, lastName: person.lastName, currentBirthDate: person.birthDate, status: 'error', message: 'Fecha inválida o posterior a hoy.' }
    }
    return {
      dni, birthDate: normalized, firstName: person.firstName, lastName: person.lastName,
      currentBirthDate: person.birthDate,
      status: person.birthDate === normalized ? 'sin_cambios' : 'actualizar',
      message: person.birthDate === normalized ? 'La fecha ya coincide.' : 'Se actualizará únicamente la fecha de nacimiento.',
    }
  })
}

export const previewBirthDateUpdate = createServerFn({ method: 'POST' })
  .inputValidator(z.object({ csv: z.string().min(1).max(5_000_000) }))
  .handler(async ({ data }) => {
    await requireUser(['admin'])
    const rows = await buildBirthDateImportPreview(data.csv)
    return {
      rows,
      updateCount: rows.filter((row) => row.status === 'actualizar').length,
      unchangedCount: rows.filter((row) => row.status === 'sin_cambios').length,
      emptyCount: rows.filter((row) => row.status === 'fecha_vacia').length,
      notFoundCount: rows.filter((row) => row.status === 'no_encontrado').length,
      errorCount: rows.filter((row) => row.status === 'error').length,
    }
  })

export const confirmBirthDateUpdate = createServerFn({ method: 'POST' })
  .inputValidator(z.object({ csv: z.string().min(1).max(5_000_000) }))
  .handler(async ({ data }) => {
    const user = await requireUser(['admin'])
    const rows = await buildBirthDateImportPreview(data.csv)
    const errors = rows.filter((row) => row.status === 'error')
    if (errors.length) throw new Error('El archivo contiene fechas o DNI inválidos. Corregilos antes de confirmar.')
    const toUpdate = rows.filter((row) => row.status === 'actualizar')

    await db.transaction(async (tx) => {
      for (const row of toUpdate) {
        const [person] = await tx.select({ id: people.id, birthDate: people.birthDate })
          .from(people).where(eq(people.dni, row.dni))
        if (!person) throw new Error(`El socio con DNI ${row.dni} ya no existe. No se completó la operación.`)
        if (person.birthDate === row.birthDate) continue
        await tx.update(people).set({ birthDate: row.birthDate, updatedAt: new Date() })
          .where(eq(people.id, person.id))
        await tx.insert(auditLogs).values({
          userId: user.userId,
          action: 'actualizar_fecha_nacimiento_masiva',
          entityType: 'person',
          entityId: String(person.id),
          details: { dni: row.dni, previousBirthDate: person.birthDate, newBirthDate: row.birthDate, source: 'admin_config_csv' },
        })
      }
    })
    return { updated: toUpdate.length, skipped: rows.length - toUpdate.length }
  })

export const previewMembersImport = createServerFn({ method: 'POST' })
  .inputValidator((data: { csv: string }) => data)
  .handler(async ({ data }) => {
    const user = await requireUser()
    if (user.role !== 'admin') {
      throw new Error('Solo un administrador puede importar socios.')
    }

    const rows = parseCsv(data.csv)
    if (rows.length < 2) {
      return { rows: [], newCount: 0, updateCount: 0, errorCount: 0 }
    }

    const header = rows[0].map((h) => slug(h))
    const dataRows = rows.slice(1)

    const existingMembers = await db.select().from(members)
    const existingByNumber = new Map(
      existingMembers.map((m) => [m.memberNumber, m]),
    )

    const parsed: Array<{
      row: Partial<ImportRowT>
      errors: string[]
      action: 'nuevo' | 'actualizar'
    }> = []

    for (const raw of dataRows) {
      const obj: Partial<ImportRowT> = {}
      header.forEach((h, idx) => {
        const key = HEADER_ALIASES[h]
        if (key) (obj as Record<string, string>)[key] = raw[idx]?.trim()
      })

      const errors: string[] = []
      if (!obj.memberNumber) errors.push('Falta número de socio')
      if (!obj.memberSince) {
        errors.push('Falta fecha de alta como socio')
      } else {
        const memberSince = normalizeBirthDate(obj.memberSince)
        if (!memberSince) {
          errors.push(`Fecha de alta como socio inválida: ${obj.memberSince}`)
          obj.memberSince = ''
        } else {
          obj.memberSince = memberSince
        }
      }
      if (!obj.dni) errors.push('Falta DNI')
      else obj.dni = normalizeDni(obj.dni)
      if (!obj.firstName) errors.push('Falta nombre')
      if (!obj.lastName) errors.push('Falta apellido')

      if (obj.birthDate) {
        const iso = normalizeBirthDate(obj.birthDate)
        if (!iso) {
          errors.push(`Fecha de nacimiento inválida: ${obj.birthDate}`)
          obj.birthDate = null
        } else {
          obj.birthDate = iso
        }
      } else {
        obj.birthDate = null
      }

      if (obj.status) {
        const s = slug(String(obj.status))
        obj.status = s.startsWith('inact') ? 'inactivo' : 'activo'
      } else {
        obj.status = 'activo'
      }

      if (obj.category) {
        const c = slug(String(obj.category))
        if (c.includes('deport') || c === 'dep') {
          obj.category = 'deportista'
        } else if (c.includes('menor') || c === 'nino' || c === 'nina') {
          obj.category = 'menor'
        } else {
          obj.category = 'general'
        }
      } else {
        obj.category = 'general'
      }

      const action =
        obj.memberNumber && existingByNumber.has(obj.memberNumber)
          ? 'actualizar'
          : 'nuevo'

      parsed.push({ row: obj, errors, action })
    }

    return {
      rows: parsed,
      newCount: parsed.filter((p) => p.action === 'nuevo' && p.errors.length === 0)
        .length,
      updateCount: parsed.filter(
        (p) => p.action === 'actualizar' && p.errors.length === 0,
      ).length,
      errorCount: parsed.filter((p) => p.errors.length > 0).length,
    }
  })

export const confirmMembersImport = createServerFn({ method: 'POST' })
  .inputValidator((data: { rows: ImportRowT[] }) => data)
  .handler(async ({ data }) => {
    const user = await requireUser()
    if (user.role !== 'admin') {
      throw new Error('Solo un administrador puede importar socios.')
    }

    let created = 0
    let updated = 0

    for (const row of data.rows) {
      const dni = normalizeDni(row.dni)
      let [person] = await db.select().from(people).where(eq(people.dni, dni))

      if (!person) {
        ;[person] = await db
          .insert(people)
          .values({
            dni,
            firstName: row.firstName,
            lastName: row.lastName,
            birthDate: normalizeBirthDate(row.birthDate) || null,
            phone: row.phone || null,
            email: row.email || null,
            address: row.address || null,
          })
          .returning()
      } else {
        ;[person] = await db
          .update(people)
          .set({
            firstName: row.firstName,
            lastName: row.lastName,
            birthDate: row.birthDate || person.birthDate,
            phone: row.phone || person.phone,
            email: row.email || person.email,
            address: row.address || person.address,
            updatedAt: new Date(),
          })
          .where(eq(people.id, person.id))
          .returning()
      }

      const memberNumber = String(row.memberNumber).trim()

      const [byNumber] = await db
        .select()
        .from(members)
        .where(eq(members.memberNumber, memberNumber))

      const [byPerson] = await db
        .select()
        .from(members)
        .where(eq(members.personId, person.id))

      if (byNumber) {
        // Mismo número de socio → actualizar
        await db
          .update(members)
          .set({
            personId: person.id,
            memberSince: row.memberSince,
            memberStatus: row.status,
            category: row.category ?? 'general',
            updatedAt: new Date(),
          })
          .where(eq(members.id, byNumber.id))
        updated++
      } else if (byPerson) {
        // La persona ya es socio con otro número → actualizar esa ficha
        // (evita error de person_id duplicado)
        await db
          .update(members)
          .set({
            memberNumber,
            memberSince: row.memberSince,
            memberStatus: row.status,
            category: row.category ?? 'general',
            updatedAt: new Date(),
          })
          .where(eq(members.id, byPerson.id))
        updated++
      } else {
        await db.insert(members).values({
          personId: person.id,
          memberNumber,
          memberSince: row.memberSince,
          memberStatus: row.status,
          category: row.category ?? 'general',
        })
        created++
      }
    }

    return { created, updated }
  })

export const listMembers = createServerFn({ method: 'GET' }).handler(async () => {
  await requireUser()
  const rows = await db
    .select({ member: members, person: people })
    .from(members)
    .innerJoin(people, eq(members.personId, people.id))
    .orderBy(members.memberNumber)
    .limit(5000)

  const result = []
  for (const row of rows) {
    const [conv] = await db
      .select({
        conventionId: conventions.id,
        conventionName: conventions.name,
      })
      .from(conventionBeneficiaries)
      .innerJoin(
        conventions,
        eq(conventionBeneficiaries.conventionId, conventions.id),
      )
      .where(
        and(
          eq(conventionBeneficiaries.personId, row.person.id),
          eq(conventionBeneficiaries.status, 'activo'),
          eq(conventions.status, 'activo'),
        ),
      )
      .limit(1)

    result.push({
      ...row,
      convention: conv ?? null,
    })
  }

  return result
})

async function assignPersonConvention(
  personId: number,
  conventionId: number | null | undefined,
) {
  // undefined = no tocar el convenio
  if (conventionId === undefined) return

  await db
    .update(conventionBeneficiaries)
    .set({ status: 'inactivo' })
    .where(
      and(
        eq(conventionBeneficiaries.personId, personId),
        eq(conventionBeneficiaries.status, 'activo'),
      ),
    )

  if (conventionId == null) return

  const [existing] = await db
    .select()
    .from(conventionBeneficiaries)
    .where(
      and(
        eq(conventionBeneficiaries.personId, personId),
        eq(conventionBeneficiaries.conventionId, conventionId),
      ),
    )

  if (existing) {
    await db
      .update(conventionBeneficiaries)
      .set({ status: 'activo' })
      .where(eq(conventionBeneficiaries.id, existing.id))
  } else {
    await db.insert(conventionBeneficiaries).values({
      personId,
      conventionId,
      status: 'activo',
    })
  }
}

const UpsertMemberInput = z.object({
  memberId: z.number().optional(),
  personId: z.number().optional(),
  memberNumber: z.string().min(1),
  memberSince: z.string().min(1),
  dni: z.string().min(6),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  birthDate: z.string().optional().nullable(),
  phone: z.string().optional().nullable(),
  email: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  memberStatus: z.enum(['activo', 'inactivo']).default('activo'),
  category: z.enum(['general', 'deportista', 'menor']).default('general'),
  conventionId: z.number().nullable().optional(),
})

export const upsertMember = createServerFn({ method: 'POST' })
  .inputValidator(UpsertMemberInput)
  .handler(async ({ data }) => {
    const user = await requireUser()
    if (user.role !== 'admin' && user.role !== 'encargado') {
      throw new Error('No tenés permisos para cargar o editar socios.')
    }

    const dni = normalizeDni(data.dni)
    const memberNumber = data.memberNumber.trim()

    const [byNumber] = await db
      .select()
      .from(members)
      .where(eq(members.memberNumber, memberNumber))

    if (byNumber && byNumber.id !== data.memberId) {
      throw new Error(`Ya existe un socio con el número ${memberNumber}.`)
    }

    let [person] = await db.select().from(people).where(eq(people.dni, dni))

    if (person && data.personId && person.id !== data.personId) {
      throw new Error('Ese DNI pertenece a otra persona distinta.')
    }

    if (!person) {
      ;[person] = await db
        .insert(people)
        .values({
          dni,
          firstName: data.firstName.trim(),
          lastName: data.lastName.trim(),
          birthDate: data.birthDate || null,
          phone: data.phone || null,
          email: data.email || null,
          address: data.address || null,
        })
        .returning()
    } else {
      ;[person] = await db
        .update(people)
        .set({
          firstName: data.firstName.trim(),
          lastName: data.lastName.trim(),
          birthDate: data.birthDate || null,
          phone: data.phone || null,
          email: data.email || null,
          address: data.address || null,
          updatedAt: new Date(),
        })
        .where(eq(people.id, person.id))
        .returning()
    }

    const [memberByPerson] = await db
      .select()
      .from(members)
      .where(eq(members.personId, person.id))

    if (data.memberId) {
      const [existing] = await db
        .select()
        .from(members)
        .where(eq(members.id, data.memberId))

      if (!existing) throw new Error('El socio no existe.')

      if (memberByPerson && memberByPerson.id !== existing.id) {
        throw new Error('Esa persona ya está cargada como otro socio.')
      }

      const [updated] = await db
        .update(members)
        .set({
          memberNumber,
          memberSince: data.memberSince,
          personId: person.id,
          memberStatus: data.memberStatus,
          category: data.category,
          updatedAt: new Date(),
        })
        .where(eq(members.id, data.memberId))
        .returning()

      await assignPersonConvention(person.id, data.conventionId)
      return { member: updated, person }
    }

    if (memberByPerson) {
      throw new Error('Esa persona ya está registrada como socio.')
    }

    const [created] = await db
      .insert(members)
      .values({
        personId: person.id,
        memberNumber,
        memberSince: data.memberSince,
        memberStatus: data.memberStatus,
        category: data.category,
      })
      .returning()

      await assignPersonConvention(person.id, data.conventionId)
    return { member: created, person }
  })
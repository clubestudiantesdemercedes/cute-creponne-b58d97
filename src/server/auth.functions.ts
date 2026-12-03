import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import bcrypt from 'bcryptjs'
import { eq } from 'drizzle-orm'
import { getAppSession } from '@/lib/session.server'
import { getSessionUser, requireUser } from './auth.server'
import { db } from './db.server'
import { users, auditLogs } from '../../db/schema'

export const getCurrentUser = createServerFn({ method: 'GET' }).handler(async () => {
  return getSessionUser()
})

export const login = createServerFn({ method: 'POST' })
  .inputValidator(
    z.object({
      username: z.string().min(1),
      password: z.string().min(1),
    }),
  )
  .handler(async ({ data }) => {
    const username = data.username.trim().toLowerCase()

    // La autenticación se realiza exclusivamente contra los usuarios registrados en la base de datos.
    const { authenticateUser } = await import('./auth.db.server')
    const user = await authenticateUser(username, data.password)

    if (!user) {
      return {
        ok: false as const,
        error: 'Usuario o contraseña incorrectos.',
      }
    }

    const session = await getAppSession()
    await session.update({ user })

    return { ok: true as const }
  })

const ChangeMyPasswordInput = z.object({
  currentPassword: z.string().min(1, 'Ingresá tu contraseña actual.'),
  newPassword: z.string()
    .min(8, 'La nueva contraseña debe tener al menos 8 caracteres.')
    .max(128, 'La nueva contraseña no puede superar los 128 caracteres.'),
  confirmPassword: z.string().min(1, 'Confirmá la nueva contraseña.'),
}).superRefine((data, ctx) => {
  if (data.newPassword !== data.confirmPassword) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Las contraseñas nuevas no coinciden.',
      path: ['confirmPassword'],
    })
  }
})

/**
 * Cada usuario cambia exclusivamente su propia contraseña desde Mi cuenta.
 * El ID se obtiene de la sesión y nunca se acepta desde el navegador.
 */
export const changeMyPassword = createServerFn({ method: 'POST' })
  .inputValidator(ChangeMyPasswordInput)
  .handler(async ({ data }) => {
    const requester = await requireUser(['admin', 'operador', 'guardavidas'])
    const [currentUser] = await db
      .select({
        id: users.id,
        username: users.username,
        passwordHash: users.passwordHash,
        active: users.active,
      })
      .from(users)
      .where(eq(users.id, requester.userId))

    if (!currentUser || !currentUser.active) {
      throw new Error('La cuenta no está disponible.')
    }

    const validCurrentPassword = await bcrypt.compare(
      data.currentPassword,
      currentUser.passwordHash,
    )
    if (!validCurrentPassword) {
      throw new Error('La contraseña actual es incorrecta.')
    }

    const samePassword = await bcrypt.compare(
      data.newPassword,
      currentUser.passwordHash,
    )
    if (samePassword) {
      throw new Error('La nueva contraseña debe ser diferente de la actual.')
    }

    const passwordHash = await bcrypt.hash(data.newPassword, 10)

    await db.transaction(async (tx) => {
      await tx.update(users)
        .set({ passwordHash })
        .where(eq(users.id, requester.userId))

      await tx.insert(auditLogs).values({
        userId: requester.userId,
        action: 'cambiar_contrasena',
        entityType: 'user',
        entityId: String(requester.userId),
        details: { username: currentUser.username },
      })
    })

    return { ok: true as const }
  })

export const logout = createServerFn({ method: 'POST' }).handler(async () => {
  const session = await getAppSession()
  await session.clear()
  return { ok: true as const }
})

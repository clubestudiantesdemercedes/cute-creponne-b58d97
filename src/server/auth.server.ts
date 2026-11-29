import { redirect } from '@tanstack/react-router'
import { eq } from 'drizzle-orm'
import { getAppSession, type SessionUser } from '@/lib/session.server'
import { db } from './db.server'
import { users } from '../../db/schema'

export async function getSessionUser(): Promise<SessionUser | null> {
  const session = await getAppSession()
  const savedUser = session.data.user
  if (!savedUser) return null

  // La sesión nunca debe conservar permisos antiguos si el usuario fue
  // desactivado o si un administrador modificó su rol.
  const [currentUser] = await db
    .select({
      id: users.id,
      username: users.username,
      fullName: users.fullName,
      role: users.role,
      active: users.active,
    })
    .from(users)
    .where(eq(users.id, savedUser.userId))

  if (!currentUser || !currentUser.active) {
    await session.clear()
    return null
  }

  const freshUser: SessionUser = {
    userId: currentUser.id,
    username: currentUser.username,
    fullName: currentUser.fullName,
    role: currentUser.role === 'admin'
      ? 'admin'
      : currentUser.role === 'guardavidas'
        ? 'guardavidas'
        : 'operador',
  }

  if (
    freshUser.username !== savedUser.username ||
    freshUser.fullName !== savedUser.fullName ||
    freshUser.role !== savedUser.role
  ) {
    await session.update({ user: freshUser })
  }

  return freshUser
}

export async function requireUser(
  allowedRoles: SessionUser['role'][] = ['admin', 'operador'],
): Promise<SessionUser> {
  const user = await getSessionUser()
  if (!user) throw redirect({ to: '/login' })
  if (!allowedRoles.includes(user.role)) {
    throw new Error('No tenés permisos para acceder a esta función.')
  }
  return user
}

export function requireRole(user: SessionUser, roles: SessionUser['role'][]) {
  if (!roles.includes(user.role)) {
    throw new Error('No tenés permisos para realizar esta acción.')
  }
}

export { ROLE_LABELS } from '@/lib/roles'

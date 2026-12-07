import { useSession } from '@tanstack/react-start/server'

export type SessionUser = {
  userId: number
  username: string
  fullName: string
  role: 'admin' | 'operador' | 'guardavidas'
}

type SessionData = {
  user?: SessionUser
}

const configuredSessionPassword =
  process.env.SESSION_SECRET ?? process.env.session_secret

if (process.env.NODE_ENV === 'production' && !configuredSessionPassword) {
  throw new Error('Falta configurar SESSION_SECRET en el entorno de producción.')
}

const SESSION_PASSWORD =
  configuredSessionPassword ??
  'natatorio-estudiantes-dev-secret-please-set-SESSION_SECRET-env-var-32chars'

export function getAppSession() {
  return useSession<SessionData>({
    password: SESSION_PASSWORD,
    name: 'natatorio_session',
    cookie: { sameSite: 'lax' },
  })
}

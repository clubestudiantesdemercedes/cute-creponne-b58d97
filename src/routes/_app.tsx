import { createFileRoute, Outlet, redirect } from '@tanstack/react-router'
import { getCurrentUser } from '@/server/auth.functions'
import { AppShell } from '@/components/AppShell'

export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ location }) => {
    const user = await getCurrentUser()
    if (!user) throw redirect({ to: '/login' })
    if (user.role === 'guardavidas' && !['/', '/ingreso', '/mi-cuenta'].includes(location.pathname)) {
      throw redirect({ to: '/' })
    }
    return { user }
  },
  component: AppLayout,
})

function AppLayout() {
  const { user } = Route.useRouteContext()
  return (
    <AppShell user={user}>
      <Outlet />
    </AppShell>
  )
}

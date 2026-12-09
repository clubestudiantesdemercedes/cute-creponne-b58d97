import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireUser } from './auth.server'
import { readSportsParentPlanConfig, writeSportsParentPlanEnabled } from './sports-parent.server'

export const getSportsParentPlanConfig = createServerFn({ method: 'GET' }).handler(async () => {
  await requireUser()
  return readSportsParentPlanConfig()
})

export const setSportsParentPlanEnabled = createServerFn({ method: 'POST' })
  .inputValidator(z.object({ enabled: z.boolean() }))
  .handler(async ({ data }) => {
    const user = await requireUser(['admin'])
    await writeSportsParentPlanEnabled(data.enabled, user.userId)
    return { enabled: data.enabled }
  })

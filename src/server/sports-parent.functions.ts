import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { eq, and, isNull } from 'drizzle-orm'
import { db } from './db.server'
import { appConfig, plans, prices, auditLogs } from '../../db/schema'
import { requireUser } from './auth.server'

const CONFIG_KEY = 'sports_parent_plan_enabled'

async function resolveDailyMemberPlan() {
  const matches = await db.select().from(plans).where(eq(plans.active, true))
  const daily = matches.filter((plan) =>
    plan.name.trim().toLocaleLowerCase('es') === 'pase diario' &&
    plan.durationUnit === 'dia' &&
    plan.durationValue === 1,
  )
  if (daily.length !== 1) {
    throw new Error('Debe existir un único plan activo llamado “Pase diario”, con duración de 1 día.')
  }
  const plan = daily[0]
  const [price] = await db.select().from(prices).where(and(
    eq(prices.planId, plan.id),
    eq(prices.conditionType, 'socio'),
    isNull(prices.conventionId),
    eq(prices.active, true),
  ))
  if (!price || price.amount <= 0) {
    throw new Error('El Pase diario no tiene una tarifa activa válida para socios.')
  }
  return { planId: plan.id, planName: plan.name, price: price.amount }
}

export const getSportsParentPlanConfig = createServerFn({ method: 'GET' }).handler(async () => {
  await requireUser()
  const [setting] = await db.select().from(appConfig).where(eq(appConfig.key, CONFIG_KEY))
  const enabled = setting?.value === 'true'
  let dailyPlan: { planId: number; planName: string; price: number } | null = null
  let configurationError: string | null = null
  try {
    dailyPlan = await resolveDailyMemberPlan()
  } catch (error) {
    configurationError = error instanceof Error ? error.message : 'No se pudo validar el Pase diario.'
  }
  return { enabled, available: !!dailyPlan, dailyPlan, configurationError }
})

export const setSportsParentPlanEnabled = createServerFn({ method: 'POST' })
  .inputValidator(z.object({ enabled: z.boolean() }))
  .handler(async ({ data }) => {
    const user = await requireUser(['admin'])
    if (data.enabled) await resolveDailyMemberPlan()
    await db.insert(appConfig).values({ key: CONFIG_KEY, value: String(data.enabled) })
      .onConflictDoUpdate({ target: appConfig.key, set: { value: String(data.enabled) } })
    await db.insert(auditLogs).values({
      userId: user.userId,
      action: data.enabled ? 'habilitar_plan_padre_deportista' : 'deshabilitar_plan_padre_deportista',
      entityType: 'app_config',
      entityId: CONFIG_KEY,
      details: { enabled: data.enabled },
    })
    return { enabled: data.enabled }
  })

export async function resolveSportsParentDailyPlan() {
  return resolveDailyMemberPlan()
}

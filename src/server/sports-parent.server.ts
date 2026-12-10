import { eq, and, isNull } from 'drizzle-orm'
import { db } from './db.server'
import { appConfig, plans, prices, auditLogs } from '../../db/schema'

const CONFIG_KEY = 'sports_parent_plan_enabled'

async function resolveDailyMemberPlan() {
  // La pantalla Planes y tarifas crea el período diario con el nombre "Día".
  // La duración es el identificador estable; no exigimos el alias "Pase diario".
  const dailyPlans = await db.select().from(plans).where(and(
    eq(plans.active, true),
    eq(plans.durationUnit, 'dia'),
    eq(plans.durationValue, 1),
  ))
  if (dailyPlans.length !== 1) {
    throw new Error('Debe existir un único plan activo de duración 1 día en Planes y tarifas.')
  }
  const plan = dailyPlans[0]
  const memberPrices = await db.select().from(prices).where(and(
    eq(prices.planId, plan.id),
    eq(prices.conditionType, 'socio'),
    isNull(prices.conventionId),
    eq(prices.active, true),
  ))
  const validPrices = memberPrices.filter((price) => price.amount > 0)
  if (validPrices.length !== 1) {
    throw new Error('El plan diario debe tener una única tarifa activa válida para socios.')
  }
  return { planId: plan.id, planName: plan.name, price: validPrices[0].amount }
}

export async function readSportsParentPlanConfig() {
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
}

export async function writeSportsParentPlanEnabled(enabled: boolean, userId: number) {
  if (enabled) await resolveDailyMemberPlan()
  await db.insert(appConfig).values({ key: CONFIG_KEY, value: String(enabled) })
    .onConflictDoUpdate({ target: appConfig.key, set: { value: String(enabled) } })
  await db.insert(auditLogs).values({
    userId,
    action: enabled ? 'habilitar_plan_padre_deportista' : 'deshabilitar_plan_padre_deportista',
    entityType: 'app_config',
    entityId: CONFIG_KEY,
    details: { enabled },
  })
}

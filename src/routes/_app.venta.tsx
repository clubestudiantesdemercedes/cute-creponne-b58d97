import { createFileRoute } from '@tanstack/react-router'
import { useState, useEffect } from 'react'
import {
  UserCheck,
  UserPlus,
  Handshake,
  Trash2,
  ArrowLeft,
  Search,
  Loader2,
  CheckCircle2,
  MessageCircle,
} from 'lucide-react'
import { getPersonPermitQueueEnd } from '@/server/permits.functions'


import {
  searchMembers,
  searchNonMembers,
  createOrUpdatePerson,
  listActiveConventions,
  createConventionBeneficiary,
  getPersonConvention,
  updatePersonPhone,
  updatePersonContactDetails,
} from '@/server/people.functions'

import { upsertMember } from '@/server/members.functions'
import { formatARS, formatDateAR, formatDateTimeAR, todayISO } from '@/lib/format'
import { listPlans, listAllPrices } from '@/server/plans.functions'
import { createSale, previewFieldEntryCharge } from '@/server/sales.functions'
import { getSportsParentPlanConfig } from '@/server/sports-parent.functions'
import { getMembershipPaymentSaleAlert } from '@/server/membership-payments.functions'
import { processSaleEmailDeliveries } from '@/server/sale-email.functions'
import { QrCode } from '@/components/QrCode'
import { computePermitDates, dayAfterISO } from '@/lib/permit'

export const Route = createFileRoute('/_app/venta')({
  loader: async () => {
    const [plans, prices, conventions, sportsParentConfig] = await Promise.all([
      listPlans(),
      listAllPrices(),
      listActiveConventions(),
      getSportsParentPlanConfig(),
    ])

    return { plans, prices, conventions, sportsParentConfig }
  },

  component: VentaRapida,
})

type ConditionType = 'socio' | 'deportista' | 'no_socio' | 'convenio'

type PersonData = {
  personId: number
  fullName: string
  dni: string
  firstName: string
  lastName: string
  birthDate: string
  phone: string
  email: string
  address: string
  conditionType: ConditionType
  conventionId: number | null
  conventionName?: string
  memberNumber?: string
  isJubilado?: boolean
  isSportsParent?: boolean
}

type CartItem = {
  tempId: string
  personId: number
  fullName: string
  dni: string
  conditionType: ConditionType
  conventionId: number | null
  conventionName?: string
  planId: number
  planName: string
  price: number
  isFree?: boolean
  isJubilado?: boolean
  isSportsParent?: boolean
}


type CartItemWithDiscount = CartItem & {
  originalPrice: number
  discountPercent: number
}

function calculateFamilyDiscount(items: CartItem[], enabled: boolean): CartItemWithDiscount[] {
  const result: CartItemWithDiscount[] = items.map((item) => ({
    ...item,
    originalPrice: item.price,
    discountPercent: 0,
  }))
  if (!enabled || result.length < 3) return result

  // Los dos planes más caros quedan sin descuento; el tercero recibe 50%
  // y el cuarto y siguientes 75%. En empates se conserva el orden del carrito.
  const order = result
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !item.isSportsParent)
    .map(({ item, index }) => ({ index, price: item.originalPrice }))
    .sort((a, b) => b.price - a.price || a.index - b.index)

  order.forEach(({ index }, position) => {
    if (position < 2) return
    const discountPercent = position === 2 ? 50 : 75
    result[index].discountPercent = discountPercent
    result[index].price = Math.round(
      result[index].originalPrice * (100 - discountPercent) / 100,
    )
  })
  return result
}

type FieldEntryCartItem = {
  tempId: string
  personId: number
  fullName: string
  dni: string
  conventionId: number | null
  conventionName?: string
  isJubilado: boolean
  amount: number
  category: string
  isExempt: boolean
}

type Step =
  | { name: 'elegir_tipo' }
  | { name: 'buscar_socio' }
  | { name: 'buscar_no_socio' }
  | {
      name: 'verificar_persona'
      person: PersonData
      source: 'no_socio'
    }
  | {
      name: 'elegir_convenio'
      person: PersonData
    }
  | {
      name: 'elegir_plan'
      person: PersonData
    }
  | { name: 'carrito' }
  | {
      name: 'confirmada'
      sale: any
      items: any[]
      permits: any[]
      fieldEntryCharges: any[]
      emailDeliveries: any[]
      emailQueueError: string | null
    }

function VentaRapida() {
  const { plans, prices, conventions, sportsParentConfig } = Route.useLoaderData()

  const [cart, setCart] = useState<CartItem[]>([])
  const [fieldEntryCart, setFieldEntryCart] = useState<FieldEntryCartItem[]>([])
  const [applyFamilyDiscount, setApplyFamilyDiscount] = useState(false)

  useEffect(() => {
    if (cart.length < 3) setApplyFamilyDiscount(false)
  }, [cart.length])

  const [step, setStep] = useState<Step>({
    name: 'elegir_tipo',
  })

  function priceFor(
    planId: number,
    conditionType: ConditionType,
    conventionId: number | null,
  ) {
    if (conditionType === 'convenio' && conventionId) {
      const convention = conventions.find((c) => c.id === conventionId)
      if (convention?.isFree) return 0
      const specific = prices.find(
        (p) =>
          p.planId === planId &&
          p.conditionType === 'convenio' &&
          p.conventionId === conventionId,
      )

      if (specific) return specific.amount
    }

    const generic = prices.find(
      (p) =>
        p.planId === planId &&
        p.conditionType === conditionType &&
        !p.conventionId,
    )

    return generic?.amount ?? 0
  }

  async function addFieldEntryToCart(person: PersonData) {
    if (person.conditionType !== 'no_socio' && person.conditionType !== 'convenio') return
    if (fieldEntryCart.some((item) => item.personId === person.personId)) {
      alert('El ingreso al campo de esta persona ya está en el carrito.')
      return
    }
    try {
      const charge = await previewFieldEntryCharge({ data: {
        personId: person.personId,
        isJubilado: !!person.isJubilado,
        conventionId: person.conventionId,
      } })
      const convention = conventions.find((item) => item.id === charge.conventionId)
      setFieldEntryCart((current) => [...current, {
        tempId: crypto.randomUUID(),
        personId: person.personId,
        fullName: person.fullName,
        dni: person.dni,
        conventionId: charge.conventionId,
        conventionName: convention?.name ?? person.conventionName,
        isJubilado: !!person.isJubilado,
        amount: charge.amount,
        category: charge.category,
        isExempt: charge.amount === 0,
      }])
      setStep({ name: 'elegir_tipo' })
    } catch (error) {
      alert(error instanceof Error ? error.message : 'No se pudo calcular el ingreso al campo.')
    }
  }

  function addToCart(
    person: PersonData,
    planId: number,
    isSportsParent = false,
  ) {
    const plan = plans.find((p) => p.id === planId)

    if (!plan) return

    const conditionType =
      person.conditionType === 'convenio'
        ? 'convenio'
        : person.isJubilado && person.conditionType !== 'no_socio'
          ? 'deportista'
          : person.conditionType

    const price = isSportsParent
      ? (sportsParentConfig.dailyPlan?.price ?? 0)
      : priceForPerson(person, planId, priceFor)

    setCart((current) => [
      ...current,
      {
        tempId: crypto.randomUUID(),
        personId: person.personId,
        fullName: person.fullName,
        dni: person.dni,
        conditionType,
        conventionId: person.conventionId,
        conventionName: person.conventionName,
        planId,
        planName: plan.name,
        price,
        isFree: conditionType === 'convenio' && !!conventions.find((c) => c.id === person.conventionId)?.isFree,
        isJubilado: !!person.isJubilado,
        isSportsParent,
      },
    ])

    setStep({ name: 'elegir_tipo' })
  }

  const cartWithDiscounts = calculateFamilyDiscount(cart, applyFamilyDiscount)
  const total = cartWithDiscounts.reduce((acc, item) => acc + item.price, 0) +
    fieldEntryCart.reduce((acc, item) => acc + item.amount, 0)
  const cartCount = cart.length + fieldEntryCart.length
  const isFreeCart = total === 0

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-6 space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-slate-900">
          Venta rápida
        </h1>

        {cartCount > 0 &&
          step.name !== 'carrito' &&
          step.name !== 'confirmada' && (
            <button
              onClick={() =>
                setStep({ name: 'carrito' })
              }
              className="text-sm font-semibold bg-blue-900 text-white px-4 py-2 rounded-lg"
            >
              Ver carrito ({cartCount}) —{' '}
              {isFreeCart ? 'Sin cargo' : formatARS(total)}
            </button>
          )}
      </div>

      {step.name === 'elegir_tipo' && (
        <ElegirTipo
          onSocio={() =>
            setStep({ name: 'buscar_socio' })
          }
          onNoSocio={() =>
            setStep({ name: 'buscar_no_socio' })
          }
          hasCart={cart.length > 0 || fieldEntryCart.length > 0}
          onVerCarrito={() =>
            setStep({ name: 'carrito' })
          }
        />
      )}

      {step.name === 'buscar_socio' && (
        <BuscarSocio
          onBack={() =>
            setStep({ name: 'elegir_tipo' })
          }
          onFound={(person) =>
            setStep({
              name: 'elegir_plan',
              person,
            })
          }
        />
      )}

{step.name === 'buscar_no_socio' && (
        <BuscarNoSocio
          onBack={() =>
            setStep({ name: 'elegir_tipo' })
          }
          onFound={(person) =>
            setStep({
              name: 'elegir_plan',
              person,
            })
          }
        />
      )}

      {step.name === 'verificar_persona' && (
        <VerificarPersona
          person={step.person}
          onBack={() =>
            setStep({ name: 'buscar_no_socio' })
          }
          onContinue={(person) => {
            setStep({
              name: 'elegir_convenio',
              person,
            })
          }}
          onNoConvenio={(person) => {
            setStep({
              name: 'elegir_plan',
              person: {
                ...person,
                conditionType: 'no_socio',
                conventionId: null,
                conventionName: undefined,
              },
            })
          }}
        />
      )}

      {step.name === 'elegir_convenio' && (
        <ElegirConvenio
          conventions={conventions}
          person={step.person}
          onBack={() =>
            setStep({
              name: 'verificar_persona',
              person: step.person,
              source: 'no_socio',
            })
          }
          onSelect={async (convention) => {
            try {
              const result =
                await createConventionBeneficiary({
                  data: {
                    dni: step.person.dni,
                    firstName:
                      step.person.firstName,
                    lastName:
                      step.person.lastName,
                    birthDate:
                      step.person.birthDate || null,
                    phone:
                      step.person.phone || null,
                    email:
                      step.person.email || null,
                    address:
                      step.person.address || null,
                    notes: null,
                    conventionId:
                      convention.id,
                    employeeCode: null,
                  },
                })

              const updatedPerson: PersonData = {
                ...step.person,
                personId: result.person.id,
                fullName: `${result.person.firstName} ${result.person.lastName}`,
                dni: result.person.dni,
                firstName: result.person.firstName,
                lastName: result.person.lastName,
                conditionType: 'convenio',
                conventionId: convention.id,
                conventionName: convention.name,
              }

              setStep({
                name: 'elegir_plan',
                person: updatedPerson,
              })
            } catch (error) {
              alert(
                error instanceof Error
                  ? error.message
                  : 'No se pudo registrar el convenio.',
              )
            }
          }}
        />
      )}

      {step.name === 'elegir_plan' && (
        <ElegirPlan
          plans={plans}
          persona={step.person}
          sportsParentEnabled={sportsParentConfig.enabled && sportsParentConfig.available}
          sportsParentPlan={sportsParentConfig.dailyPlan}
          isFreeConvention={!!conventions.find((c) => c.id === step.person.conventionId)?.isFree}
          priceFor={priceFor}
          onBack={() =>
            setStep({
              name:
                step.person.conditionType ===
                'convenio'
                  ? 'elegir_convenio'
                  : step.person.conditionType ===
                      'no_socio'
                    ? 'verificar_persona'
                    : 'buscar_socio',
              ...(step.person.conditionType ===
              'no_socio'
                ? {
                    person: step.person,
                    source: 'no_socio' as const,
                  }
                : step.person.conditionType ===
                    'convenio'
                  ? {
                      person: step.person,
                    }
                  : {}),
            } as Step)
          }
          onSelect={(planId, includeFieldEntry) => {
            addToCart(step.person, planId)
            if (includeFieldEntry) addFieldEntryToCart(step.person)
          }}
          onSelectSportsParent={(planId) => addToCart(step.person, planId, true)}
          onAddFieldEntry={() => addFieldEntryToCart(step.person)}
          canAddFieldEntry={step.person.conditionType === 'no_socio' || step.person.conditionType === 'convenio'}
          onToggleJubilado={(value) =>
            setStep({
              ...step,
              person: {
                ...step.person,
                isJubilado: value,
              },
            })
          }
        />
      )}

      {step.name === 'carrito' && (
        <Carrito
          cart={cartWithDiscounts}
          fieldEntries={fieldEntryCart}
          total={total}
          applyFamilyDiscount={applyFamilyDiscount}
          onApplyFamilyDiscount={setApplyFamilyDiscount}
          onRemoveFieldEntry={(id) => setFieldEntryCart((current) => current.filter((item) => item.tempId !== id))}
          onRemove={(id) =>
            setCart((current) =>
              current.filter(
                (item) => item.tempId !== id,
              ),
            )
          }
          onAddMore={() =>
            setStep({ name: 'elegir_tipo' })
          }
          onConfirmed={(
            sale,
            items,
            permitsResult,
            fieldEntryCharges,
            emailDeliveries,
            emailQueueError,
          ) =>
            setStep({
              name: 'confirmada',
              sale,
              items,
              permits: permitsResult,
              fieldEntryCharges,
              emailDeliveries,
              emailQueueError,
            })
          }
        />
      )}

      {step.name === 'confirmada' && (
        <VentaConfirmada
          sale={step.sale}
          items={step.items}
          permits={step.permits}
          fieldEntryCharges={step.fieldEntryCharges}
          initialEmailDeliveries={step.emailDeliveries}
          emailQueueError={step.emailQueueError}
          onNueva={() => {
            setCart([])
            setFieldEntryCart([])
            setStep({ name: 'elegir_tipo' })
          }}
        />
      )}
    </div>
  )
}

function BigButton({
  icon: Icon,
  label,
  color,
  onClick,
}: {
  icon: any
  label: string
  color: string
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      className={`${color} text-white rounded-2xl p-6 flex flex-col items-center gap-3 shadow-md active:scale-95 transition-transform`}
    >
      <Icon className="w-10 h-10" />
      <span className="font-bold text-lg">
        {label}
      </span>
    </button>
  )
}

function ElegirTipo({
  onSocio,
  onNoSocio,
  hasCart,
  onVerCarrito,
}: {
  onSocio: () => void
  onNoSocio: () => void
  hasCart: boolean
  onVerCarrito: () => void
}) {
  return (
    <div className="space-y-4">
      <p className="text-slate-600 font-medium">
        ¿Qué tipo de persona ingresa?
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <BigButton
          icon={UserCheck}
          label="SOCIO"
          color="bg-emerald-600"
          onClick={onSocio}
        />

        <BigButton
          icon={UserPlus}
          label="NO SOCIO"
          color="bg-blue-800"
          onClick={onNoSocio}
        />
      </div>

      {hasCart && (
        <button
          onClick={onVerCarrito}
          className="w-full text-center text-blue-800 font-semibold underline text-sm"
        >
          Ir al carrito y confirmar venta
        </button>
      )}
    </div>
  )
}

function Card({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <div className="bg-white rounded-xl shadow-sm p-5">
      {children}
    </div>
  )
}

function BackLink({
  onBack,
}: {
  onBack: () => void
}) {
  return (
    <button
      onClick={onBack}
      className="flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-700 mb-1"
    >
      <ArrowLeft className="w-4 h-4" />
      Volver
    </button>
  )
}

/* ============================================================
   SOCIOS
   ============================================================ */

function BuscarSocio({
  onBack,
  onFound,
}: {
  onBack: () => void
  onFound: (person: PersonData) => void
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<
    Awaited<ReturnType<typeof searchMembers>>
  >([])
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<
    (typeof results)[number] | null
  >(null)
  const [override, setOverride] = useState(false)

  const [mode, setMode] = useState<'buscar' | 'crear'>('buscar')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null as string | null)

  const [memberNumber, setMemberNumber] = useState('')
  const [category, setCategory] = useState<
    'general' | 'deportista' | 'menor'
  >('general')
  const [personForm, setPersonForm] = useState({
    dni: '',
    firstName: '',
    lastName: '',
    birthDate: '',
    phone: '',
    email: '',
    address: '',
  })

  async function doSearch(e?: React.FormEvent) {
    e?.preventDefault()
    setLoading(true)
    setSelected(null)
    setOverride(false)
    try {
      const rows = await searchMembers({
        data: { query: query.trim() },
      })
      setResults(rows)
    } finally {
      setLoading(false)
    }
  }

  function personFromMember(
    row: (typeof results)[number],
  ): PersonData {
    const cat = (row.member as { category?: string }).category
    const age = ageYears(row.person.birthDate ?? '')
    const conditionType: ConditionType =
      cat === 'deportista' ||
      (age != null && age <= 12)
        ? 'deportista'
        : 'socio'

    return {
      personId: row.person.id,
      fullName: `${row.person.firstName} ${row.person.lastName}`,
      dni: row.person.dni,
      firstName: row.person.firstName,
      lastName: row.person.lastName,
      birthDate: row.person.birthDate ?? '',
      phone: row.person.phone ?? '',
      email: row.person.email ?? '',
      address: row.person.address ?? '',
      conditionType,
      conventionId: null,
      memberNumber: row.member.memberNumber,
      isJubilado: false,
    }
  }

  async function createNewMember(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const result = await upsertMember({
        data: {
          memberNumber: memberNumber.trim(),
          dni: personForm.dni.trim(),
          firstName: personForm.firstName.trim(),
          lastName: personForm.lastName.trim(),
          birthDate: personForm.birthDate || null,
          phone: personForm.phone.trim() || null,
          email: personForm.email.trim() || null,
          address: personForm.address.trim() || null,
          memberStatus: 'activo',
          category,
        },
      })

      const age = ageYears(result.person.birthDate ?? '')
      const conditionType: ConditionType =
        category === 'deportista' ||
        (age != null && age <= 12)
          ? 'deportista'
          : 'socio'

      onFound(
        await withPersonConvention({
          personId: result.person.id,
          fullName: `${result.person.firstName} ${result.person.lastName}`,
          dni: result.person.dni,
          firstName: result.person.firstName,
          lastName: result.person.lastName,
          birthDate: result.person.birthDate ?? '',
          phone: result.person.phone ?? '',
          email: result.person.email ?? '',
          address: result.person.address ?? '',
          conditionType:
            category === 'deportista' ||
            (age != null && age <= 12)
              ? 'deportista'
              : 'socio',
          conventionId: null,
          isJubilado: false,
        }),
      )
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo registrar el socio.',
      )
    } finally {
      setSaving(false)
    }
  }

  // ---------- Alta de socio nuevo ----------
  if (mode === 'crear') {
    return (
      <Card>
        <BackLink
          onBack={() => {
            setMode('buscar')
            setError(null)
          }}
        />

        <h2 className="font-bold text-lg mb-1">
          Registrar socio nuevo
        </h2>
        <p className="text-sm text-slate-500 mb-4">
          Completá número de socio, categoría y datos personales.
          Luego seguís con la venta.
        </p>

        {error && (
          <div className="mb-3 bg-red-50 border border-red-200 text-red-700 rounded-lg p-3 text-sm">
            {error}
          </div>
        )}

        <form onSubmit={createNewMember} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="text-sm">
              <span className="text-slate-600">N° de socio *</span>
              <input
                required
                value={memberNumber}
                onChange={(e) => setMemberNumber(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
              />
            </label>
            <label className="text-sm">
              <span className="text-slate-600">Categoría *</span>
              <select
                value={category}
                onChange={(e) =>
                  setCategory(
                    e.target.value as 'general' | 'deportista' | 'menor',
                  )
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
              >
                <option value="general">Socio general</option>
                <option value="deportista">Deportista</option>
                <option value="menor">Menor (socio)</option>
              </select>
            </label>
            <label className="text-sm">
              <span className="text-slate-600">DNI *</span>
              <input
                required
                value={personForm.dni}
                onChange={(e) =>
                  setPersonForm({
                    ...personForm,
                    dni: e.target.value.replace(/[^\d]/g, ''),
                  })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
              />
            </label>
            <label className="text-sm">
              <span className="text-slate-600">Fecha de nacimiento</span>
              <input
                type="date"
                value={personForm.birthDate}
                onChange={(e) =>
                  setPersonForm({
                    ...personForm,
                    birthDate: e.target.value,
                  })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
              />
            </label>
            <label className="text-sm">
              <span className="text-slate-600">Nombre *</span>
              <input
                required
                value={personForm.firstName}
                onChange={(e) =>
                  setPersonForm({
                    ...personForm,
                    firstName: e.target.value,
                  })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
              />
            </label>
            <label className="text-sm">
              <span className="text-slate-600">Apellido *</span>
              <input
                required
                value={personForm.lastName}
                onChange={(e) =>
                  setPersonForm({
                    ...personForm,
                    lastName: e.target.value,
                  })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
              />
            </label>
            <label className="text-sm">
              <span className="text-slate-600">Teléfono</span>
              <input
                value={personForm.phone}
                onChange={(e) =>
                  setPersonForm({
                    ...personForm,
                    phone: e.target.value,
                  })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
              />
            </label>
            <label className="text-sm">
              <span className="text-slate-600">Email</span>
              <input
                type="email"
                value={personForm.email}
                onChange={(e) =>
                  setPersonForm({
                    ...personForm,
                    email: e.target.value,
                  })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
              />
            </label>
            <label className="text-sm sm:col-span-2">
              <span className="text-slate-600">Domicilio</span>
              <input
                value={personForm.address}
                onChange={(e) =>
                  setPersonForm({
                    ...personForm,
                    address: e.target.value,
                  })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
              />
            </label>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full bg-emerald-600 disabled:opacity-50 text-white font-semibold py-3 rounded-lg"
          >
            {saving ? 'Guardando...' : 'Registrar socio y continuar'}
          </button>
        </form>
      </Card>
    )
  }

  // ---------- Socio ya elegido ----------
  if (selected) {
    const active = selected.member.memberStatus === 'activo'

    return (
      <Card>
        <BackLink
          onBack={() => {
            setSelected(null)
            setOverride(false)
          }}
        />

        <h2 className="font-bold text-lg mb-3">Confirmar socio</h2>

        <div className="bg-slate-50 rounded-lg p-4 space-y-2">
          <h3 className="font-semibold text-sm text-slate-700">Datos de identidad · Solo lectura</h3>
          <p className="font-semibold text-lg">{selected.person.lastName}, {selected.person.firstName}</p>
          <p className="text-sm text-slate-600">Socio N° {selected.member.memberNumber} — DNI {selected.person.dni}</p>
          <p className="text-sm text-slate-600">Fecha de nacimiento: {selected.person.birthDate ? formatDateAR(selected.person.birthDate) : 'No registrada'}</p>
          <p className={`mt-2 inline-block px-3 py-1 rounded-full text-xs font-bold ${active ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
            {active ? 'SOCIO ACTIVO' : 'SOCIO INACTIVO'}
          </p>
          <p className="text-xs text-slate-500">Documento, número de socio, nombre, apellido y fecha de nacimiento solo pueden corregirse en Administración.</p>
        </div>
        <DatosContactoEditor
          key={selected.person.id}
          person={personFromMember(selected)}
          onSaved={(contact) => setSelected((current) => current ? ({ ...current, person: { ...current.person, ...contact } }) : current)}
        />

        {!active && (
          <div className="mt-3 bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-800">
            <p className="font-medium mb-2">
              Este socio figura inactivo. No se le puede aplicar la
              tarifa de socio sin autorización de un administrador.
            </p>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={override}
                onChange={(e) => setOverride(e.target.checked)}
              />
              Un administrador autorizó continuar como socio
            </label>
          </div>
        )}

        <button
          type="button"
          disabled={!active && !override}
          onClick={async () => {
  if (!selected) return
  onFound(await withPersonConvention(personFromMember(selected)))
}}
          className="mt-4 w-full bg-emerald-600 disabled:opacity-40 text-white font-semibold py-3 rounded-lg"
        >
          Continuar
        </button>
      </Card>
    )
  }

  // ---------- Búsqueda ----------
  return (
    <Card>
      <BackLink onBack={onBack} />

      <h2 className="font-bold text-lg mb-3">Buscar socio</h2>

      <form onSubmit={doSearch} className="flex gap-2">
        <input
          className="flex-1 rounded-lg border border-slate-300 px-3 py-2.5"
          placeholder="N° socio, DNI, nombre o apellido"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
        />
        <button
          type="submit"
          className="bg-blue-900 text-white px-4 rounded-lg flex items-center gap-1.5 font-semibold"
        >
          {loading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Search className="w-4 h-4" />
          )}
          Buscar
        </button>
      </form>

      <button
        type="button"
        onClick={() => {
          setError(null)
          setMemberNumber('')
          setCategory('general')
          setPersonForm({
            dni: query.replace(/\D/g, '') || '',
            firstName: '',
            lastName: '',
            birthDate: '',
            phone: '',
            email: '',
            address: '',
          })
          setMode('crear')
        }}
        className="mt-3 text-sm text-emerald-700 font-semibold underline"
      >
        + Registrar socio nuevo
      </button>

      <ul className="mt-4 divide-y divide-slate-100">
        {results.map((r) => (
          <li key={r.member.id}>
            <button
              type="button"
              onClick={() => setSelected(r)}
              className="w-full text-left py-3 hover:bg-slate-50 px-1 rounded"
            >
              <p className="font-medium">
                {r.person.firstName} {r.person.lastName}
              </p>
              <p className="text-xs text-slate-500">
                Socio N° {r.member.memberNumber} — DNI {r.person.dni} —{' '}
                {r.member.memberStatus === 'activo' ? 'Activo' : 'Inactivo'}
              </p>
            </button>
          </li>
        ))}

        {results.length === 0 && !loading && (
          <li className="text-slate-400 text-sm py-3">
            No hay resultados.{' '}
            <button
              type="button"
              onClick={() => setMode('crear')}
              className="text-emerald-700 font-semibold underline"
            >
              Registrar socio nuevo
            </button>
          </li>
        )}
      </ul>
    </Card>
  )
}

/* ============================================================
   PERSONA
   ============================================================ */

type PersonFormData = {
  dni: string
  firstName: string
  lastName: string
  birthDate: string
  phone: string
  email: string
  address: string
}

function PersonForm({
  initial,
  onSubmit,
  submitLabel,
}: {
  initial: Partial<PersonFormData>
  onSubmit: (
    data: PersonFormData,
  ) => void | Promise<void>
  submitLabel: string
}) {
  const [form, setForm] =
    useState<PersonFormData>({
      dni: initial.dni ?? '',
      firstName: initial.firstName ?? '',
      lastName: initial.lastName ?? '',
      birthDate: initial.birthDate ?? '',
      phone: initial.phone ?? '',
      email: initial.email ?? '',
      address: initial.address ?? '',
    })

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void onSubmit(form)
      }}
      className="space-y-3"
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field
          label="DNI *"
          value={form.dni}
          onChange={(v) =>
            setForm({ ...form, dni: v })
          }
          required
        />

        <Field
          label="Fecha de nacimiento"
          type="date"
          value={form.birthDate}
          onChange={(v) =>
            setForm({
              ...form,
              birthDate: v,
            })
          }
        />

        <Field
          label="Nombre *"
          value={form.firstName}
          onChange={(v) =>
            setForm({
              ...form,
              firstName: v,
            })
          }
          required
        />

        <Field
          label="Apellido *"
          value={form.lastName}
          onChange={(v) =>
            setForm({
              ...form,
              lastName: v,
            })
          }
          required
        />

        <Field
          label="Teléfono"
          value={form.phone}
          onChange={(v) =>
            setForm({
              ...form,
              phone: v,
            })
          }
        />

        <Field
          label="Email"
          type="email"
          value={form.email}
          onChange={(v) =>
            setForm({
              ...form,
              email: v,
            })
          }
        />
      </div>

      <Field
        label="Domicilio"
        value={form.address}
        onChange={(v) =>
          setForm({
            ...form,
            address: v,
          })
        }
      />

      <button
        type="submit"
        className="w-full bg-blue-900 text-white font-semibold py-3 rounded-lg"
      >
        {submitLabel}
      </button>
    </form>
  )
}

function Field({
  label,
  value,
  onChange,
  type = 'text',
  required,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  type?: string
  required?: boolean
}) {
  return (
    <label className="block text-sm">
      <span className="text-slate-600">
        {label}
      </span>

      <input
        type={type}
        value={value}
        onChange={(e) =>
          onChange(e.target.value)
        }
        required={required}
        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
      />
    </label>
  )
}

/* ============================================================
   BUSCAR NO SOCIO
   ============================================================ */

function BuscarNoSocio({
  onBack,
  onFound,
}: {
  onBack: () => void
  onFound: (person: PersonData) => void
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<
    Awaited<ReturnType<typeof searchNonMembers>>
  >([])
  const [loading, setLoading] = useState(false)
  const [mode, setMode] = useState<'buscar' | 'crear'>('buscar')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null as string | null)

  async function doSearch(e?: React.FormEvent) {
    e?.preventDefault()
    setLoading(true)
    try {
      const rows = await searchNonMembers({
        data: { query: query.trim() },
      })
      setResults(rows)
    } finally {
      setLoading(false)
    }
  }

  async function selectPerson(row: (typeof results)[number]) {
    const person = row.person
    onFound(
      await withPersonConvention({
        personId: person.id,
        fullName: `${person.firstName} ${person.lastName}`,
        dni: person.dni,
        firstName: person.firstName,
        lastName: person.lastName,
        birthDate: person.birthDate ?? '',
        phone: person.phone ?? '',
        email: person.email ?? '',
        address: person.address ?? '',
        conditionType: 'no_socio',
        conventionId: null,
        isJubilado: false,
      }),
    )
  }

  async function createNew(data: PersonFormData) {
    setSaving(true)
    setError(null)
    try {
      const result = await createOrUpdatePerson({
        data: {
          dni: data.dni.trim(),
          firstName: data.firstName.trim(),
          lastName: data.lastName.trim(),
          birthDate: data.birthDate || null,
          phone: data.phone.trim() || null,
          email: data.email.trim() || null,
          address: data.address.trim() || null,
        },
      })

      const p = result.person
      onFound(
        await withPersonConvention({
          personId: p.id,
          fullName: `${p.firstName} ${p.lastName}`,
          dni: p.dni,
          firstName: p.firstName,
          lastName: p.lastName,
          birthDate: p.birthDate ?? '',
          phone: p.phone ?? '',
          email: p.email ?? '',
          address: p.address ?? '',
          conditionType: 'no_socio',
          conventionId: null,
          isJubilado: false,
        }),
      )
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : 'No se pudo cargar la persona.',
      )
    } finally {
      setSaving(false)
    }
  }

  if (mode === 'crear') {
    return (
      <Card>
        <BackLink onBack={() => setMode('buscar')} />

        <h2 className="font-bold text-lg mb-1">
          Cargar persona nueva (no socio)
        </h2>
        <p className="text-sm text-slate-500 mb-4">
          Completá los datos y seguí con la venta. La fecha de
          nacimiento es importante si es menor (descuento 50%).
        </p>

        {error && (
          <div className="mb-3 bg-red-50 border border-red-200 text-red-700 rounded-lg p-3 text-sm">
            {error}
          </div>
        )}

        <PersonForm
          initial={{
            dni: query.replace(/\D/g, '') || '',
          }}
          submitLabel={saving ? 'Guardando...' : 'Guardar y continuar'}
          onSubmit={createNew}
        />
      </Card>
    )
  }

  return (
    <Card>
      <BackLink onBack={onBack} />

      <h2 className="font-bold text-lg mb-1">Buscar no socio</h2>
      <p className="text-sm text-slate-500 mb-3">
        Buscá por DNI, nombre o apellido. Si no está cargado, podés
        darlo de alta acá mismo.
      </p>

      <form onSubmit={doSearch} className="flex gap-2">
        <input
          className="flex-1 rounded-lg border border-slate-300 px-3 py-2.5"
          placeholder="DNI, nombre o apellido"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
        />
        <button
          type="submit"
          className="bg-blue-900 text-white px-4 rounded-lg flex items-center gap-1.5 font-semibold"
        >
          {loading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Search className="w-4 h-4" />
          )}
          Buscar
        </button>
      </form>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => {
            setQuery('')
            void doSearch()
          }}
          className="text-sm text-blue-800 font-semibold underline"
        >
          Ver todas las personas no socias
        </button>
        <span className="text-slate-300">|</span>
        <button
          type="button"
          onClick={() => {
            setError(null)
            setMode('crear')
          }}
          className="text-sm text-emerald-700 font-semibold underline"
        >
          + Cargar persona nueva
        </button>
      </div>

      <ul className="mt-4 divide-y divide-slate-100">
        {results.map((r) => (
          <li key={r.person.id}>
            <button
              type="button"
              onClick={() => selectPerson(r)}
              className="w-full text-left py-3 hover:bg-slate-50 px-1 rounded"
            >
              <p className="font-medium">
                {r.person.lastName}, {r.person.firstName}
              </p>
              <p className="text-xs text-slate-500">
                DNI {r.person.dni}
              </p>
              {r.person.phone && (
                <p className="text-xs text-slate-500">
                  Tel: {r.person.phone}
                </p>
              )}
            </button>
          </li>
        ))}

        {results.length === 0 && !loading && (
          <li className="text-slate-400 text-sm py-3">
            No hay resultados.{' '}
            <button
              type="button"
              onClick={() => setMode('crear')}
              className="text-emerald-700 font-semibold underline"
            >
              Cargar persona nueva
            </button>
          </li>
        )}
      </ul>
    </Card>
  )
}

/* ============================================================
   VERIFICAR DATOS Y CONVENIO
   ============================================================ */

function DatosContactoEditor({
  person,
  onSaved,
}: {
  person: PersonData
  onSaved: (contact: { phone: string; address: string; email: string }) => void
}) {
  const [phone, setPhone] = useState(person.phone)
  const [address, setAddress] = useState(person.address)
  const [email, setEmail] = useState(person.email)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setMessage(null)
    setError(null)
    try {
      const updated = await updatePersonContactDetails({
        data: { personId: person.personId, phone, address, email },
      })
      const contact = { phone: updated.phone ?? '', address: updated.address ?? '', email: updated.email ?? '' }
      setPhone(contact.phone)
      setAddress(contact.address)
      setEmail(contact.email)
      onSaved(contact)
      setMessage('Datos de contacto guardados correctamente.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron guardar los datos.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={save} className="mt-4 rounded-xl border border-blue-200 bg-blue-50/50 p-4 space-y-3">
      <div>
        <h3 className="font-semibold text-sm text-slate-800">Datos de contacto</h3>
        <p className="text-xs text-slate-500 mt-1">Se pueden corregir desde Ventas y se actualizan en la ficha de la persona.</p>
      </div>
      <label className="block text-sm">
        <span className="text-slate-600">Teléfono</span>
        <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Teléfono con característica" className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2" />
      </label>
      <label className="block text-sm">
        <span className="text-slate-600">Domicilio / dirección</span>
        <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Dirección" className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2" />
      </label>
      <label className="block text-sm">
        <span className="text-slate-600">Correo electrónico</span>
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="correo@ejemplo.com" className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2" />
      </label>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {message && <p className="text-sm text-emerald-700">{message}</p>}
      <button type="submit" disabled={saving} className="w-full rounded-lg bg-blue-900 px-4 py-3 font-semibold text-white disabled:opacity-50">
        {saving ? 'Guardando…' : 'Guardar datos de contacto'}
      </button>
    </form>
  )
}

function VerificarPersona({
  person: initialPerson,
  onBack,
  onContinue,
  onNoConvenio,
}: {
  person: PersonData
  onBack: () => void
  onContinue: (person: PersonData) => void
  onNoConvenio: (person: PersonData) => void
}) {
  const [person, setPerson] = useState(initialPerson)
  const hasMissingData = !person.phone || !person.email || !person.address
  const updateContact = (contact: { phone: string; address: string; email: string }) =>
    setPerson((current) => ({ ...current, ...contact }))

  return (
    <Card>
      <BackLink onBack={onBack} />
      <h2 className="font-bold text-lg mb-1">Verificar datos de la persona</h2>
      <p className="text-sm text-slate-500 mb-4">Revisá la información antes de continuar con la venta.</p>
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2">
        <h3 className="font-semibold text-sm text-slate-700">Datos de identidad · Solo lectura</h3>
        <p className="font-bold text-lg">{person.lastName}, {person.firstName}</p>
        <p className="text-sm"><strong>DNI / documento:</strong> {person.dni}</p>
        <p className="text-sm"><strong>Número de socio:</strong> No corresponde (no socio)</p>
        <p className="text-sm"><strong>Fecha de nacimiento:</strong> {person.birthDate ? formatDateAR(person.birthDate) : 'No registrada'}</p>
        <p className="text-xs text-slate-500 pt-1">Documento, nombre, apellido y fecha de nacimiento no se pueden modificar desde Ventas. Para corregirlos, contactá a Administración.</p>
      </div>
      <DatosContactoEditor key={person.personId} person={person} onSaved={updateContact} />
      {hasMissingData && (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Hay datos de contacto pendientes. Podés completarlos ahora o continuar y actualizarlos más adelante.
        </div>
      )}
      <div className="mt-5">
        <p className="font-bold text-base mb-3">¿Esta persona pertenece a un convenio?</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button onClick={() => onNoConvenio(person)} className="bg-blue-800 hover:bg-blue-900 text-white font-semibold py-3 rounded-lg">No, venta común</button>
          <button onClick={() => onContinue(person)} className="bg-violet-700 hover:bg-violet-800 text-white font-semibold py-3 rounded-lg">Sí, pertenece a un convenio</button>
        </div>
      </div>
    </Card>
  )
}

function ElegirConvenio({
  conventions,
  person,
  onBack,
  onSelect,
}: {
  conventions: Array<{
    id: number
    name: string
    type: string
  }>
  person: PersonData
  onBack: () => void
  onSelect: (c: {
    id: number
    name: string
  }) => void
}) {
  return (
    <Card>
      <BackLink onBack={onBack} />

      <h2 className="font-bold text-lg mb-1">
        Seleccioná el convenio
      </h2>

      <p className="text-sm text-slate-500 mb-4">
        Persona: {person.firstName}{' '}
        {person.lastName} — DNI {person.dni}
      </p>

      <div className="bg-violet-50 border border-violet-200 rounded-lg p-3 text-sm text-violet-800 mb-4">
        Si la persona presenta una credencial o
        comprobante del convenio, podés asociarla ahora
        aunque todavía no estuviera registrada como
        beneficiaria.
      </div>

      <ul className="divide-y divide-slate-100">
        {conventions.map((c) => (
          <li key={c.id}>
            <button
              onClick={() => onSelect(c)}
              className="w-full text-left py-4 hover:bg-slate-50 px-2 rounded font-medium"
            >
              <p>{c.name}</p>

              {c.type && (
                <p className="text-xs text-slate-500 mt-1">
                  {c.type}
                </p>
              )}
            </button>
          </li>
        ))}

        {conventions.length === 0 && (
          <li className="text-slate-400 text-sm py-3">
            No hay convenios activos cargados.
          </li>
        )}
      </ul>
    </Card>
  )
}

/* ============================================================
   PLANES
   ============================================================ */

function ElegirPlan({
  plans,
  persona,
  sportsParentEnabled,
  sportsParentPlan,
  isFreeConvention,
  priceFor,
  onBack,
  onSelect,
  onSelectSportsParent,
  onAddFieldEntry,
  canAddFieldEntry,
  onToggleJubilado,
}: {
  plans: Array<{
    id: number
    name: string
    description: string | null
    active: boolean
  }>
  sportsParentEnabled: boolean
  sportsParentPlan: { planId: number; planName: string; price: number } | null
  persona: PersonData
  isFreeConvention: boolean
  priceFor: (
    planId: number,
    conditionType: ConditionType,
    conventionId: number | null,
  ) => number
  onBack: () => void
  onSelect: (planId: number, includeFieldEntry: boolean) => void
  onSelectSportsParent: (planId: number) => void
  onAddFieldEntry: () => void
  canAddFieldEntry: boolean
  onToggleJubilado: (value: boolean) => void
}) {
  const tariffType =
    persona.conditionType === 'convenio'
      ? 'convenio'
      : persona.isJubilado && persona.conditionType !== 'no_socio'
        ? 'deportista'
        : persona.conditionType
  const [queueEnd, setQueueEnd] = useState(null as string | null)
  const [includeFieldEntry, setIncludeFieldEntry] = useState(false)
  const [fieldEntryPrice, setFieldEntryPrice] = useState<number | null>(null)
  const [membershipAlert, setMembershipAlert] = useState<{ latestPeriod: string | null; periodsBehind: number | null; showAlert: boolean } | null>(null)

  useEffect(() => {
    let cancelled = false
    setFieldEntryPrice(null)
    if (canAddFieldEntry) {
      void previewFieldEntryCharge({ data: {
        personId: persona.personId,
        isJubilado: !!persona.isJubilado,
        conventionId: persona.conventionId,
      } }).then((charge) => {
        if (!cancelled) setFieldEntryPrice(charge.amount)
      }).catch(() => {
        if (!cancelled) setFieldEntryPrice(null)
      })
    }
    return () => { cancelled = true }
  }, [persona.personId, persona.isJubilado, persona.conventionId, canAddFieldEntry])

  useEffect(() => {
    let cancelled = false
    void getPersonPermitQueueEnd({
      data: { personId: persona.personId },
    }).then((end) => {
      if (!cancelled) setQueueEnd(end)
    })
    return () => {
      cancelled = true
    }
  }, [persona.personId])

  return (
    <Card>
      <BackLink onBack={onBack} />

      <h2 className="font-bold text-lg mb-1">
        Seleccioná el plan
      </h2>

      <p className="text-sm text-slate-500 mb-1">
        {persona.firstName} {persona.lastName} — DNI{' '}
        {persona.dni}
      </p>

      {membershipAlert?.showAlert && (
        <div role="status" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-3 text-sm text-amber-950">
          <strong className="block">Atención: revisar cuotas sociales</strong>
          <span>
            El último período registrado como abonado es {membershipAlert.latestPeriod?.split('-').reverse().join('/')}.
            Hay más de dos períodos sin pagos registrados desde entonces. Esta advertencia es informativa y no impide continuar con la venta.
          </span>
        </div>
      )}

      {persona.conditionType !== 'deportista' && (persona.conditionType !== 'socio' || (ageYears(persona.birthDate) ?? 0) >= 13) && (
        <label className="flex items-center gap-2 mb-4 text-sm bg-amber-50 border border-amber-200 rounded-lg px-3 py-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={!!persona.isJubilado}
            onChange={(e) => onToggleJubilado(e.target.checked)}
            className="w-4 h-4"
          />
          <span>
            <span className="font-semibold text-slate-800">
              Es jubilado
            </span>
            <span className="text-slate-600">
              {' '}
              — aplica tarifa reducida (igual que deportista / menor)
            </span>
          </span>
        </label>
      )}


      <p className="text-sm font-semibold text-blue-800 mb-4">
        {persona.isJubilado
          ? 'Jubilado (tarifa reducida)'
          : isNoSocioMenor(persona)
            ? 'No socio menor (hasta 12 años) — 50% de descuento'
            : conditionLabel(persona.conditionType)}
        {persona.conventionName
          ? ` — ${persona.conventionName}`
          : ''}
      </p>

      {canAddFieldEntry && (
        <div className="mb-4 space-y-3 rounded-lg border border-blue-200 bg-blue-50 p-3">
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="checkbox" checked={includeFieldEntry} onChange={(e) => setIncludeFieldEntry(e.target.checked)} className="mt-0.5" />
            <span><strong>Sumar ingreso al campo de deportes</strong><span className="block text-slate-600">{fieldEntryPrice === null ? 'Consultando tarifa…' : fieldEntryPrice === 0 ? 'Exento por convenio' : `Se suman ${formatARS(fieldEntryPrice)} al plan`}. No genera permiso ni QR de pileta.</span></span>
          </label>
          <button type="button" onClick={onAddFieldEntry} disabled={fieldEntryPrice === null} className="w-full rounded-lg border border-blue-800 bg-white px-3 py-2 text-sm font-semibold text-blue-900 disabled:opacity-50">
            Registrar solamente ingreso al campo — {fieldEntryPrice === null ? 'Consultando…' : fieldEntryPrice === 0 ? 'SIN CARGO' : formatARS(fieldEntryPrice)}
          </button>
        </div>
      )}

      {sportsParentEnabled && sportsParentPlan && persona.conditionType === 'no_socio' && (
        <div className="rounded-lg border-2 border-emerald-300 bg-emerald-50 p-3 space-y-2">
          <div><p className="font-semibold text-emerald-950">Plan Padre deportista</p><p className="text-sm text-emerald-800">{sportsParentPlan.planName} al valor de socio: {formatARS(sportsParentPlan.price)}. Sin descuentos adicionales.</p></div>
          <button type="button" onClick={() => onSelectSportsParent(sportsParentPlan.planId)} className="w-full rounded-lg bg-emerald-700 px-4 py-3 font-semibold text-white">Vender Pase diario — {formatARS(sportsParentPlan.price)}</button>
        </div>
      )}

      <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {plans
          .filter((p) => p.active)
          .map((p) => {
            const price = priceForPerson(persona, p.id, priceFor)

            return (
              <li key={p.id}>
                <button
                  onClick={() => onSelect(p.id, includeFieldEntry)}
                  className="w-full text-left border border-slate-200 rounded-lg p-4 hover:border-blue-600 hover:bg-blue-50 transition-colors"
                >
                  <p className="font-semibold">
                    {p.name}
                  </p>

                  {p.description && (
                    <p className="text-xs text-slate-500 mb-2">
                      {p.description}
                    </p>
                  )}

                  <p className={`text-lg font-bold ${price === 0 && persona.conditionType === 'convenio' ? 'text-violet-700' : 'text-blue-900'}`}>
                    {isFreeConvention ? 'SIN CARGO' : formatARS(price)}
                  </p>
                </button>
                  {(() => {
                    const d = previewDatesForPlan(p as any, queueEnd)
                    return (
                      <p className="text-xs text-slate-600 mt-2">
                        Vigencia: {formatDateAR(d.startDate)}
                        {' → '}
                        {formatDateAR(d.endDate)}
                        {d.queued && queueEnd ? (
                          <span className="block text-amber-700 font-medium mt-0.5">
                            Inicia al finalizar el permiso actual (
                            {formatDateAR(queueEnd)})
                          </span>
                        ) : null}
                      </p>
                    )
                  })()}
              </li>
            )
          })}
      </ul>
    </Card>
  )
}

function ageYears(birthDate: string | null | undefined): number | null {
  if (!birthDate) return null
  const birth = new Date(
    birthDate.includes('T') ? birthDate : birthDate + 'T00:00:00',
  )
  if (Number.isNaN(birth.getTime())) return null

  const today = new Date(todayISO() + 'T00:00:00')
  let age = today.getFullYear() - birth.getFullYear()
  const m = today.getMonth() - birth.getMonth()
  if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) {
    age -= 1
  }
  return age
}

function isNoSocioMenor(person: PersonData): boolean {
  if (person.conditionType !== 'no_socio') return false
  if (person.isJubilado) return false
  const age = ageYears(person.birthDate)
  return age != null && age <= 12
}

function priceForPerson(
  person: PersonData,
  planId: number,
  priceForFn: (
    planId: number,
    conditionType: ConditionType,
    conventionId: number | null,
  ) => number,
): number {
  const conditionType =
    person.conditionType === 'convenio'
      ? 'convenio'
      : person.isJubilado && person.conditionType !== 'no_socio'
        ? 'deportista'
        : person.conditionType

  let price = priceForFn(planId, conditionType, person.conventionId)

  // Jubilado no socio y menor no socio abonan el 50% de la tarifa no socio.
  if (
    person.conditionType === 'no_socio' &&
    (person.isJubilado || isNoSocioMenor(person))
  ) {
    price = Math.round(price / 2)
  }

  return price
}

/** Si la persona tiene convenio activo, la venta usa ese convenio. */
async function withPersonConvention(
  person: PersonData,
): Promise<PersonData> {
  const conv = await getPersonConvention({
    data: { personId: person.personId },
  })
  if (!conv) return person
  return {
    ...person,
    conditionType: 'convenio',
    conventionId: conv.conventionId,
    conventionName: conv.conventionName,
  }
}

function conditionLabel(c: ConditionType) {
  if (c === 'socio') return 'Socio'
  if (c === 'deportista') return 'Deportista'
  if (c === 'no_socio') return 'No socio'
  return 'Convenio'
}

function previewDatesForPlan(
  plan: {
    durationUnit: string
    durationValue: number
    seasonStart: string | null
    seasonEnd: string | null
  },
  existingEndDate: string | null,
) {
  const today = todayISO()
  let baseStart = today
  let queued = false
  if (existingEndDate && existingEndDate >= today) {
    baseStart = dayAfterISO(existingEndDate)
    queued = true
  }
  const dates = computePermitDates(plan, baseStart)
  return { startDate: dates.startDate, endDate: dates.endDate, queued }
}

/** Interpreta el prefijo del código de permiso. */
function permitKindFromCode(code: string): string {
  if (code.startsWith('SOC-')) return 'Socio'
  if (code.startsWith('NOS-')) return 'No socio'
  if (code.startsWith('NOC-')) return 'Convenio'
  return ''
}

/* ============================================================
   CARRITO
   ============================================================ */

const PAYMENT_METHODS: {
  value: string
  label: string
}[] = [
  {
    value: 'efectivo',
    label: 'Efectivo',
  },
  {
    value: 'transferencia',
    label: 'Transferencia bancaria',
  },
  {
    value: 'mercadopago',
    label: 'Mercado Pago',
  },
  {
    value: 'tarjeta',
    label: 'Tarjeta',
  },
  {
    value: 'otro',
    label: 'Otro',
  },
]

function Carrito({
  cart,
  fieldEntries,
  total,
  applyFamilyDiscount,
  onApplyFamilyDiscount,
  onRemoveFieldEntry,
  onRemove,
  onAddMore,
  onConfirmed,
}: {
  cart: CartItemWithDiscount[]
  fieldEntries: FieldEntryCartItem[]
  total: number
  applyFamilyDiscount: boolean
  onApplyFamilyDiscount: (enabled: boolean) => void
  onRemoveFieldEntry: (id: string) => void
  onRemove: (id: string) => void
  onAddMore: () => void
  onConfirmed: (
    sale: any,
    items: any[],
    permits: any[],
    fieldEntryCharges: any[],
    emailDeliveries: any[],
    emailQueueError: string | null,
  ) => void
}) {
  const [method, setMethod] =
    useState('efectivo')

  const [receiptNumber, setReceiptNumber] =
    useState('')

  const [loading, setLoading] =
    useState(false)

  const [error, setError] =
    useState<string | null>(null)

  async function confirm() {
    const isFreeSale = total === 0
    if (!isFreeSale && !receiptNumber.trim()) {
      setError('Ingresá el número del recibo manual antes de confirmar la venta.')
      return
    }

    setLoading(true)
    setError(null)

    try {
      const result = await createSale({
        data: {
          applyFamilyDiscount,
          items: cart.map((i) => ({
            personId: i.personId,
            conditionType: i.conditionType,
            conventionId: i.conventionId,
            planId: i.planId,
            isJubilado: !!i.isJubilado,
            isSportsParent: !!i.isSportsParent,
          })),
          fieldEntries: fieldEntries.map((item) => ({
            personId: item.personId,
            isJubilado: item.isJubilado,
            conventionId: item.conventionId,
          })),
          paymentMethod: isFreeSale ? 'sin_cargo' : method as any,
          receiptNumber: isFreeSale ? null : receiptNumber.trim(),
        },
      })

      onConfirmed(
        result.sale,
        result.items,
        result.permits,
        result.fieldEntryCharges ?? [],
        result.emailDeliveries ?? [],
        result.emailQueueError ?? null,
      )
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : 'No se pudo registrar la venta.',
      )
    } finally {
      setLoading(false)
    }
  }

  return (
    <Card>
      <h2 className="font-bold text-lg mb-3">
        {total === 0 ? 'Resumen del registro' : 'Resumen de la venta'}
      </h2>

      <ul className="divide-y divide-slate-100">
        {cart.map((item) => (
          <li
            key={item.tempId}
            className="py-3 flex items-center justify-between gap-2"
          >
            <div>
              <p className="font-medium">
                {item.fullName}
              </p>

              <p className="text-xs text-slate-500">
                {item.isSportsParent ? 'Padre deportista' : conditionLabel(item.conditionType)}

                {item.conventionName
                  ? ` — ${item.conventionName}`
                  : ''}{' '}
                — {item.planName}
              </p>
            </div>

            <div className="flex items-center gap-3">
              <div className="text-right">
                {item.discountPercent > 0 && <>
                  <p className="text-xs text-slate-400 line-through">{formatARS(item.originalPrice)}</p>
                  <p className="text-[11px] font-medium text-emerald-700">Descuento familiar {item.discountPercent}%</p>
                </>}
                <span className={`font-bold ${item.price === 0 && item.conditionType === 'convenio' ? 'text-violet-700' : 'text-blue-900'}`}>
                  {item.isFree ? 'SIN CARGO' : formatARS(item.price)}
                </span>
              </div>

              <button
                onClick={() =>
                  onRemove(item.tempId)
                }
                className="text-red-500"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </li>
        ))}

        {fieldEntries.map((item) => (
          <li key={item.tempId} className="py-3 flex items-center justify-between gap-2">
            <div>
              <p className="font-medium">{item.fullName}</p>
              <p className="text-xs text-slate-500">Ingreso al campo de deportes · {item.category === 'convenio_exento' ? (item.conventionName || 'Convenio') : item.category === 'jubilado' ? 'Jubilado' : item.category === 'menor' ? 'Menor hasta 12 años' : 'Mayor'}</p>
            </div>
            <div className="flex items-center gap-3">
              <span className="font-bold text-blue-900">{item.isExempt ? 'EXENTO' : formatARS(item.amount)}</span>
              <button onClick={() => onRemoveFieldEntry(item.tempId)} className="text-red-500"><Trash2 className="w-4 h-4" /></button>
            </div>
          </li>
        ))}
        {cart.length === 0 && fieldEntries.length === 0 && (
          <li className="py-4 text-slate-400 text-sm">El carrito está vacío.</li>
        )}
      </ul>

      {cart.filter((item) => !item.isSportsParent).length >= 3 && (
        <label className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 p-3 mb-3 cursor-pointer">
          <input
            type="checkbox"
            checked={applyFamilyDiscount}
            onChange={(event) => onApplyFamilyDiscount(event.target.checked)}
            className="mt-1 h-4 w-4 accent-blue-700"
          />
          <span className="text-sm text-blue-950">
            <span className="block font-semibold">Aplicar descuento familiar</span>
            <span className="block text-xs text-blue-800">Tercer plan: 50% de descuento. Cuarto y siguientes: 75%. Se aplica a los planes de menor valor, no al ingreso al campo.</span>
          </span>
        </label>
      )}

      <div className="flex justify-between items-center py-3 border-t border-slate-200 mt-2">
        <span className="font-bold">
          TOTAL
        </span>

        <span className={`font-bold text-xl ${total === 0 ? 'text-violet-700' : 'text-red-700'}`}>
          {total === 0 ? 'SIN CARGO' : formatARS(total)}
        </span>
      </div>

      <button
        onClick={onAddMore}
        className="w-full border border-blue-800 text-blue-800 font-semibold py-2.5 rounded-lg mb-4"
      >
        + Agregar otra persona
      </button>

      {(cart.length > 0 || fieldEntries.length > 0) && (
        <>
          {total === 0 ? <div className="mb-4 rounded-lg border border-violet-200 bg-violet-50 px-3 py-3 text-sm text-violet-900"><p className="font-semibold">Registro sin cargo</p><p>Se registrarán las exenciones y, si corresponde, los permisos de pileta. Esta operación no genera un cobro ni movimiento de caja.</p></div> : <>
          <label className="block text-sm font-medium text-slate-700 mb-1">
            Método de pago
          </label>

          <select
            value={method}
            onChange={(e) =>
              setMethod(e.target.value)
            }
            className="w-full rounded-lg border border-slate-300 px-3 py-2.5 mb-3"
          >
            {PAYMENT_METHODS.map((m) => (
              <option
                key={m.value}
                value={m.value}
              >
                {m.label}
              </option>
            ))}
          </select>

          <label className="block text-sm font-medium text-slate-700 mb-1">
            Número de recibo <span className="text-red-600">*</span>
          </label>
          <input
            type="text"
            value={receiptNumber}
            onChange={(e) => setReceiptNumber(e.target.value)}
            placeholder="Ingresá el número del recibo manual"
            maxLength={80}
            required
            className="w-full rounded-lg border border-slate-300 px-3 py-2.5 mb-4"
          />
          </>}

          {error && (
            <p className="text-red-700 text-sm mb-3">
              {error}
            </p>
          )}

          <button
            onClick={confirm}
            disabled={loading}
            className="w-full bg-red-700 hover:bg-red-800 disabled:opacity-60 text-white font-bold py-3.5 rounded-lg text-base"
          >
            {loading
              ? 'Confirmando...'
              : total === 0 ? 'CONFIRMAR REGISTRO' : 'CONFIRMAR VENTA'}
          </button>
        </>
      )}
    </Card>
  )
}

/* ============================================================
   WHATSAPP
   ============================================================ */

function normalizeWhatsAppPhone(phone: string) {
  let value = phone.replace(/\D/g, '')
  if (!value) return ''

  // WhatsApp requiere el formato internacional argentino para móviles: 549 + característica + número.
  if (value.startsWith('549')) return value
  if (value.startsWith('54')) return `549${value.slice(2).replace(/^9/, '')}`
  if (value.startsWith('0')) value = value.slice(1)

  return `549${value}`
}

function buildWhatsAppUrl({
  phone,
  fullName,
  dni,
  planName,
  startDate,
  endDate,
  saleNumber,
  permitCode,
}: {
  phone: string
  fullName: string
  dni: string
  planName: string
  startDate: string
  endDate: string
  saleNumber: string
  permitCode: string
}) {
  const normalizedPhone =
    normalizeWhatsAppPhone(phone)

  if (!normalizedPhone) return null

  const message = [
    '🏊 CLUB ATLÉTICO ESTUDIANTES',
    '',
    'Tu permiso para la pileta fue registrado correctamente.',
    '',
    `👤 ${fullName}`,
    `🪪 DNI: ${dni}`,
    `📋 Plan: ${planName}`,
    `📅 Válido desde: ${formatDateAR(startDate)}`,
    `📅 Válido hasta: ${formatDateAR(endDate)}`,
    `🧾 Venta N°: ${saleNumber}`,
    '',
    '🔐 Código del permiso:',
    permitCode,
    '',
    'Al ingresar, presentá el código QR correspondiente a este permiso.',
    '',
    '¡Gracias por elegir el Club Atlético Estudiantes!',
  ].join('\n')

  return `https://wa.me/${normalizedPhone}?text=${encodeURIComponent(
    message,
  )}`
}

/* ============================================================
   VENTA CONFIRMADA
   ============================================================ */

function VentaConfirmada({
  sale,
  items,
  permits,
  fieldEntryCharges,
  initialEmailDeliveries,
  emailQueueError,
  onNueva,
}: {
  sale: any
  items: any[]
  permits: any[]
  fieldEntryCharges: any[]
  initialEmailDeliveries: any[]
  emailQueueError: string | null
  onNueva: () => void
}) {
  const [emailDeliveries, setEmailDeliveries] = useState<any[]>(initialEmailDeliveries)
  const [emailBusy, setEmailBusy] = useState(false)
  const [emailNotice, setEmailNotice] = useState<string | null>(emailQueueError)
  const [phoneDrafts, setPhoneDrafts] = useState<Record<number, string>>({})
  const [savedPhones, setSavedPhones] = useState<Record<number, string>>({})
  const [phoneSavingId, setPhoneSavingId] = useState<number | null>(null)
  const [phoneSaveErrors, setPhoneSaveErrors] = useState<Record<number, string>>({})

  async function saveMissingPhone(personId: number) {
    const phone = (phoneDrafts[personId] ?? '').trim()
    if (phone.length < 6) {
      setPhoneSaveErrors((current) => ({ ...current, [personId]: 'Ingresá un teléfono válido con característica.' }))
      return
    }

    setPhoneSavingId(personId)
    setPhoneSaveErrors((current) => ({ ...current, [personId]: '' }))
    try {
      const updated = await updatePersonPhone({ data: { personId, phone } })
      setSavedPhones((current) => ({ ...current, [personId]: updated.phone ?? phone }))
    } catch (error) {
      setPhoneSaveErrors((current) => ({
        ...current,
        [personId]: error instanceof Error ? error.message : 'No se pudo guardar el teléfono.',
      }))
    } finally {
      setPhoneSavingId(null)
    }
  }

  useEffect(() => {
    const hasPendingDelivery = initialEmailDeliveries.some(
      (delivery) => delivery.status === 'pendiente',
    )
    if (!hasPendingDelivery && !emailQueueError) return

    let active = true
    setEmailBusy(true)
    processSaleEmailDeliveries({ data: { saleId: sale.id } })
      .then((rows) => {
        if (!active) return
        setEmailDeliveries(rows)
        setEmailNotice(
          rows.length === 0
            ? 'No se encontraron direcciones de correo válidas para los beneficiarios. La venta quedó registrada normalmente y no se envió ningún correo.'
            : null,
        )
      })
      .catch((error) => {
        if (active) setEmailNotice(error instanceof Error ? error.message : 'No se pudieron enviar los comprobantes.')
      })
      .finally(() => {
        if (active) setEmailBusy(false)
      })

    return () => {
      active = false
    }
  }, [sale.id, emailQueueError, initialEmailDeliveries])

  async function retryEmailDeliveries(retryUncertain = false) {
    if (retryUncertain && !window.confirm(
      'Este envío quedó con resultado incierto. Primero revisá Gmail > Enviados buscando el comprobante de esta venta. Si confirmás que no se envió, aceptá para reintentar. Podría generarse un duplicado si Gmail sí lo recibió.',
    )) return

    setEmailBusy(true)
    setEmailNotice(null)
    try {
      const rows = await processSaleEmailDeliveries({
        data: { saleId: sale.id, retryUncertain },
      })
      setEmailDeliveries(rows)
      setEmailNotice(
        rows.length === 0
          ? 'No se encontraron direcciones de correo válidas para los beneficiarios. La venta quedó registrada normalmente y no se envió ningún correo.'
          : null,
      )
    } catch (error) {
      setEmailNotice(error instanceof Error ? error.message : 'No se pudieron actualizar los envíos.')
    } finally {
      setEmailBusy(false)
    }
  }

  const statusLabels: Record<string, string> = {
    pendiente: 'Pendiente',
    procesando: 'En proceso',
    enviado: 'Enviado',
    fallido: 'Fallido',
    en_revision: 'Requiere revisión',
  }
  const retryable = emailDeliveries.some((delivery) =>
    delivery.status === 'pendiente' || delivery.status === 'fallido',
  )
  const uncertain = emailDeliveries.some((delivery) => delivery.status === 'en_revision')

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex items-center gap-2 text-emerald-700 font-bold text-lg mb-1">
          <CheckCircle2 className="w-6 h-6" />
          {sale.totalAmount === 0 ? 'Registro confirmado' : 'Venta confirmada'}
        </div>

        <p className="text-sm text-slate-500">N° de registro: {sale.saleNumber} — {sale.totalAmount === 0 ? 'SIN CARGO' : `Total: ${formatARS(sale.totalAmount)}`}</p>
        {sale.receiptNumber && <p className="text-sm font-semibold text-slate-700">Recibo manual N°: {sale.receiptNumber}</p>}
      </Card>

      <Card>
        <div className="flex items-center gap-2 font-semibold text-slate-800 mb-2">
          <span>Comprobantes por correo</span>
          {emailBusy && <Loader2 className="w-4 h-4 animate-spin" />}
        </div>
        {emailDeliveries.length === 0 && !emailNotice ? (
          <p className="text-sm text-slate-500">No se encontraron direcciones de correo válidas para los beneficiarios. La venta quedó registrada normalmente y no se envió ningún correo.</p>
        ) : emailDeliveries.length > 0 ? (
          <div className="space-y-2">
            {emailDeliveries.map((delivery) => (
              <div key={delivery.id} className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 border-b border-slate-100 pb-2 last:border-0">
                <div>
                  <p className="text-sm font-medium text-slate-800">{delivery.recipientEmail}</p>
                  <p className="text-xs text-slate-500">
                    {statusLabels[delivery.status] ?? delivery.status} · Intentos: {delivery.attempts}
                    {delivery.sentAt ? ' · Enviado: ' + formatDateTimeAR(delivery.sentAt) : ''}
                  </p>
                  {delivery.lastError && <p className="text-xs text-amber-700 mt-1">{delivery.lastError}</p>}
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {emailNotice && <p className="text-sm text-amber-700 mt-2">{emailNotice}</p>}
        {retryable && (
          <button type="button" disabled={emailBusy} onClick={() => retryEmailDeliveries(false)} className="mt-3 rounded-lg border border-blue-800 px-3 py-2 text-sm font-semibold text-blue-800 disabled:opacity-50">
            Reintentar pendientes o fallidos
          </button>
        )}
        {uncertain && (
          <button type="button" disabled={emailBusy} onClick={() => retryEmailDeliveries(true)} className="mt-3 ml-2 rounded-lg border border-amber-600 px-3 py-2 text-sm font-semibold text-amber-800 disabled:opacity-50">
            Reintentar tras revisar Gmail
          </button>
        )}
      </Card>


      {fieldEntryCharges.map((charge) => (
        <Card key={charge.id}>
          <p className="font-semibold">{charge.person?.firstName} {charge.person?.lastName}</p>
          <p className="text-sm text-slate-600">Ingreso al campo de deportes — {charge.category === 'convenio_exento' ? 'Exento por convenio' : charge.category === 'jubilado' ? 'Jubilado' : charge.category === 'menor' ? 'Menor hasta 12 años' : 'Mayor'}</p>
          <p className="font-bold text-blue-900">{charge.amount === 0 ? 'SIN CARGO' : formatARS(charge.amount)}</p>
          <p className="text-xs text-amber-700 font-semibold">COBRO CONFIRMADO · FALTA CONFIRMAR EL ACCESO FÍSICO</p>
        </Card>
      ))}

      {items.map((item) => {
        const permit = permits.find(
          (p: any) =>
            p.saleItemId === item.id,
        )

        const phone =
          savedPhones[item.person.id] ?? item.person?.phone ?? ''

        const whatsappUrl =
          permit && phone
            ? buildWhatsAppUrl({
                phone,
                fullName: `${item.person.firstName} ${item.person.lastName}`,
                dni: item.person.dni,
                planName:
                  item.plan?.name ??
                  'Pase de pileta',
                startDate:
                  permit.startDate,
                endDate:
                  permit.endDate,
                saleNumber:
                  sale.saleNumber,
                permitCode:
                  permit.code,
              })
            : null

        return (
          <Card key={item.id}>
            <div className="flex flex-col sm:flex-row gap-4 items-center sm:items-start">
              {permit && (
                <QrCode
                  value={permit.code}
                  size={160}
                />
              )}

              <div className="flex-1 text-center sm:text-left">
                <p className="font-bold text-lg">
                  {item.person.firstName}{' '}
                  {item.person.lastName}
                </p>

                <p className="text-sm text-slate-500 mb-2">
                  DNI {item.person.dni} —{' '}
                  {item.plan.name}
                </p>
                <p className="text-sm font-semibold text-slate-800">
                  Importe: {formatARS(item.unitPrice)}
                </p>
                {item.familyDiscountPercent > 0 && (
                  <p className="text-xs text-emerald-700">
                    Precio original: {formatARS(item.originalUnitPrice)} · Descuento familiar: {item.familyDiscountPercent}%
                  </p>
                )}

                <p className="font-semibold text-emerald-700">
                  PERMISO VÁLIDO
                </p>

                {permit && (
                  <>
                    <p className="text-sm text-slate-600">
                      Desde{' '}
                      {formatDateAR(
                        permit.startDate,
                      )}{' '}
                      hasta{' '}
                      {formatDateAR(
                        permit.endDate,
                      )}
                    </p>

                                        <div className="mt-3 bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <p className="text-xs text-slate-500 font-medium">
                        Código de validación
                      </p>

                      <p className="text-xs text-slate-600 mt-1">
                        Tipo:{' '}
                        <span className="font-semibold text-slate-800">
                          {permitKindFromCode(permit.code)}
                        </span>
                      </p>

                      <p className="text-lg font-bold tracking-wider text-blue-900 font-mono mt-1">
                        {permit.code}
                      </p>

                      <p className="text-xs text-slate-400 mt-2">
                        SOC = socio · NOS = no socio · NOC = convenio
                      </p>
                    </div>
                  </>
                )}

                {phone ? (
                  <p className="text-xs text-slate-500 mt-2">
                    WhatsApp: {phone}
                  </p>
                ) : (
                  <form
                    className="mt-3 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-left"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void saveMissingPhone(item.person.id)
                    }}
                  >
                    <label className="block text-sm font-medium text-slate-700" htmlFor={`whatsapp-phone-${item.person.id}`}>
                      No tiene teléfono registrado. Agregar número para enviar el permiso por WhatsApp
                    </label>
                    <input
                      id={`whatsapp-phone-${item.person.id}`}
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      value={phoneDrafts[item.person.id] ?? ''}
                      onChange={(event) => setPhoneDrafts((current) => ({ ...current, [item.person.id]: event.target.value }))}
                      placeholder="+54 9 11 1234-5678"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    />
                    {phoneSaveErrors[item.person.id] && (
                      <p role="alert" className="text-xs text-red-700">{phoneSaveErrors[item.person.id]}</p>
                    )}
                    <button
                      type="submit"
                      disabled={phoneSavingId === item.person.id || (phoneDrafts[item.person.id] ?? '').trim().length < 6}
                      className="w-full rounded-lg bg-blue-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
                    >
                      {phoneSavingId === item.person.id ? 'Guardando…' : 'Guardar teléfono'}
                    </button>
                  </form>
                )}

                {whatsappUrl && (
                  <a
                    href={whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-4 w-full sm:w-auto inline-flex items-center justify-center gap-2 bg-green-600 hover:bg-green-700 text-white font-semibold py-3 px-5 rounded-lg transition-colors"
                  >
                    <MessageCircle className="w-5 h-5" />
                    Enviar por WhatsApp
                  </a>
                )}
              </div>
            </div>
          </Card>
        )
      })}

      <button
        onClick={onNueva}
        className="w-full bg-blue-900 text-white font-semibold py-3 rounded-lg"
      >
        Registrar otra venta
      </button>
    </div>
  )
}
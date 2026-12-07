import { createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2, XCircle, ScanLine, Search, Camera, CameraOff, Dumbbell, Waves } from 'lucide-react'
import { registerEntry, listPendingFieldEntryCharges, registerFieldEntryCheckIn } from '@/server/entries.functions'
import { searchPeopleForEntry } from '@/server/permits.functions'
import { getCurrentUser } from '@/server/auth.functions'
import { formatDateAR, formatARS } from '@/lib/format'

export const Route = createFileRoute('/_app/ingreso')({
  loader: async () => {
    const user = await getCurrentUser()
    return { role: user?.role ?? 'operador' }
  },
  component: ControlIngreso,
})

type Result = Awaited<ReturnType<typeof registerEntry>>
type EntryType = 'campo_deportes' | 'pileta'
type SearchRow = Awaited<ReturnType<typeof searchPeopleForEntry>>[number]

function ControlIngreso() {
  const { role } = Route.useLoaderData()
  const isGuardavidas = role === 'guardavidas'
  const [entryType, setEntryType] = useState<EntryType | null>(isGuardavidas ? 'pileta' : null)
  const [result, setResult] = useState<Result | null>(null)
  const [mode, setMode] = useState<'scan' | 'manual'>('scan')
  const [query, setQuery] = useState('')
  const [manualResults, setManualResults] = useState<SearchRow[] | null>(null)
  const [selectedPerson, setSelectedPerson] = useState<SearchRow | null>(null)
  const [lookupError, setLookupError] = useState('')
  const [busy, setBusy] = useState(false)
  const [pendingFieldEntries, setPendingFieldEntries] = useState<Awaited<ReturnType<typeof listPendingFieldEntryCharges>>>([])
  const [fieldEntryBusyId, setFieldEntryBusyId] = useState<number | null>(null)
  const [fieldEntryError, setFieldEntryError] = useState('')

  async function refreshPendingFieldEntries() {
    if (isGuardavidas) return
    try {
      setPendingFieldEntries(await listPendingFieldEntryCharges())
    } catch (error) {
      setFieldEntryError(error instanceof Error ? error.message : 'No se pudieron cargar los ingresos pendientes.')
    }
  }

  useEffect(() => {
    void refreshPendingFieldEntries()
  }, [isGuardavidas])

  async function confirmFieldEntry(chargeId: number) {
    setFieldEntryBusyId(chargeId)
    setFieldEntryError('')
    try {
      await registerFieldEntryCheckIn({ data: { chargeId } })
      await refreshPendingFieldEntries()
    } catch (error) {
      setFieldEntryError(error instanceof Error ? error.message : 'No se pudo confirmar el ingreso.')
    } finally {
      setFieldEntryBusyId(null)
    }
  }

  async function handleCode(code: string) {
    if (busy || !entryType) return
    setBusy(true)
    setLookupError('')
    try {
      setResult(await registerEntry({ data: { code, method: 'qr', entryType } }))
    } catch (error) {
      setLookupError(error instanceof Error ? error.message : 'No se pudo validar el código.')
    } finally { setBusy(false) }
  }

  async function handleManualSearch(e: React.FormEvent) {
    e.preventDefault()
    if (!entryType || query.trim().length < 2) return
    setBusy(true)
    setResult(null)
    setSelectedPerson(null)
    setLookupError('')
    try {
      const rows = await searchPeopleForEntry({ data: { query: query.trim() } })
      setManualResults(rows)
      if (rows.length === 1) setSelectedPerson(rows[0] ?? null)
    } catch (error) {
      setManualResults(null)
      setLookupError(error instanceof Error ? error.message : 'No se pudo realizar la búsqueda.')
    } finally { setBusy(false) }
  }

  async function checkInPerson(personId: number, force = false) {
    if (!entryType) return
    setBusy(true)
    setLookupError('')
    try {
      setResult(await registerEntry({ data: { personId, method: 'manual', entryType, force } }))
    } catch (error) {
      setLookupError(error instanceof Error ? error.message : 'No se pudo registrar el ingreso.')
    } finally { setBusy(false) }
  }

  function reset() {
    setResult(null)
    setManualResults(null)
    setSelectedPerson(null)
    setQuery('')
    setLookupError('')
  }

  function changeEntryType(type: EntryType) {
    setEntryType(type)
    reset()
    setMode('scan')
  }

  function backToEntryTypeSelection() {
    if (isGuardavidas) return
    setEntryType(null)
    reset()
    setMode('scan')
  }

  if (!entryType) {
    return (
      <div className="max-w-2xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2"><ScanLine className="w-6 h-6" /> Control de ingreso</h1>
        {!isGuardavidas && (
          <section className="bg-white rounded-xl shadow-sm p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div><h2 className="font-bold text-slate-900">Ingresos al campo pendientes</h2><p className="text-xs text-slate-500">Cobros confirmados que todavía no tienen registrado el acceso físico</p></div>
              <button type="button" onClick={() => void refreshPendingFieldEntries()} className="text-sm font-semibold text-blue-800">Actualizar</button>
            </div>
            {fieldEntryError && <p role="alert" className="rounded-lg bg-red-50 border border-red-200 p-2 text-sm text-red-700">{fieldEntryError}</p>}
            {pendingFieldEntries.length === 0 ? <p className="text-sm text-slate-500">No hay ingresos pendientes de confirmar.</p> : (
              <div className="space-y-2">
                {pendingFieldEntries.map((row) => (
                  <div key={row.charge.id} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-lg border border-slate-200 p-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">{row.person.lastName}, {row.person.firstName}</p>
                      <p className="text-xs text-slate-500">DNI {row.person.dni} · Venta {row.sale.saleNumber} · {row.charge.amount === 0 ? `Exento${row.convention ? ` (${row.convention.name})` : ''}` : formatARS(row.charge.amount)}</p>
                    </div>
                    <button type="button" disabled={fieldEntryBusyId === row.charge.id} onClick={() => void confirmFieldEntry(row.charge.id)} className="shrink-0 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{fieldEntryBusyId === row.charge.id ? 'Confirmando…' : 'Confirmar ingreso'}</button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
        <div className="bg-white rounded-xl shadow-sm p-5">
          <p className="text-lg font-semibold text-slate-900 text-center mb-5">¿Qué ingreso querés registrar?</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-slate-200 bg-slate-50 p-6 opacity-80"><Dumbbell className="w-12 h-12 text-slate-500" /><div><p className="text-lg font-bold text-slate-700">Campo de deportes</p><p className="text-sm text-slate-600 mt-1">El ingreso se registra desde Ventas → No socio, donde se controla el cobro, el recibo y las exenciones.</p></div></div>
            <button onClick={() => changeEntryType('pileta')} className="flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-slate-200 bg-white p-6 hover:border-cyan-500 hover:bg-cyan-50 transition"><Waves className="w-12 h-12 text-cyan-700" /><div><p className="text-lg font-bold text-slate-900">Pileta</p><p className="text-sm text-slate-500 mt-1">Requiere permiso vigente</p></div></button>
          </div>
        </div>
      </div>
    )
  }

  const entryTypeLabel = entryType === 'campo_deportes' ? 'Campo de deportes' : 'Pileta'
  const EntryIcon = entryType === 'campo_deportes' ? Dumbbell : Waves

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 py-6 space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2"><EntryIcon className="w-6 h-6" /> Control de ingreso</h1>
        {!isGuardavidas && <button onClick={backToEntryTypeSelection} className="text-sm font-semibold text-blue-800 hover:underline">Cambiar</button>}
      </div>
      <div className={`rounded-xl border-2 p-4 flex items-center gap-3 ${entryType === 'campo_deportes' ? 'border-blue-200 bg-blue-50' : 'border-cyan-200 bg-cyan-50'}`}>
        <EntryIcon className={`w-8 h-8 ${entryType === 'campo_deportes' ? 'text-blue-800' : 'text-cyan-700'}`} />
        <div><p className="font-bold text-slate-900">{entryTypeLabel}</p><p className="text-sm text-slate-600">{entryType === 'campo_deportes' ? 'El ingreso se registra sin validar permiso de pileta.' : 'El ingreso requiere un permiso de pileta vigente.'}</p></div>
      </div>
      <div className="flex gap-2">
        <button onClick={() => { setMode('scan'); reset() }} className={`flex-1 py-2.5 rounded-lg font-semibold text-sm ${mode === 'scan' ? 'bg-blue-900 text-white' : 'bg-white border border-slate-300'}`}>Escanear QR</button>
        <button onClick={() => { setMode('manual'); reset() }} className={`flex-1 py-2.5 rounded-lg font-semibold text-sm ${mode === 'manual' ? 'bg-blue-900 text-white' : 'bg-white border border-slate-300'}`}>Buscar por DNI o nombre</button>
      </div>
      {lookupError && <p role="alert" className="rounded-lg bg-red-50 border border-red-200 text-red-700 p-3 text-sm">{lookupError}</p>}
      {!result && mode === 'scan' && <Scanner onCode={handleCode} busy={busy} />}
      {!result && mode === 'manual' && (
        <div className="bg-white rounded-xl shadow-sm p-5 space-y-4">
          <form onSubmit={handleManualSearch} className="flex gap-2">
            <input className="flex-1 min-w-0 rounded-lg border border-slate-300 px-3 py-2.5" placeholder="DNI, nombre o apellido" value={query} onChange={(e) => { setQuery(e.target.value); setManualResults(null); setSelectedPerson(null) }} autoFocus minLength={2} required />
            <button disabled={busy || query.trim().length < 2} className="bg-blue-900 text-white px-4 rounded-lg font-semibold flex items-center gap-1.5 disabled:opacity-50"><Search className="w-4 h-4" /> Buscar</button>
          </form>
          {busy && mode === 'manual' && <p className="text-sm text-slate-500">Buscando...</p>}
          {manualResults && !selectedPerson && (
            <div className="space-y-2">
              <p className="text-sm text-slate-600">{manualResults.length ? `${manualResults.length} coincidencia(s). Seleccioná a la persona correcta:` : 'No se encontraron personas con esos datos.'}</p>
              {manualResults.map((row) => <button key={row.person.id} type="button" onClick={() => setSelectedPerson(row)} className="w-full text-left rounded-lg border border-slate-200 p-3 hover:border-blue-400 hover:bg-blue-50"><span className="block font-semibold text-slate-900">{row.person.lastName}, {row.person.firstName}</span><span className="block text-sm text-slate-500">DNI {row.person.dni}</span><span className={`text-xs font-medium ${row.person.status === 'activo' ? 'text-emerald-700' : 'text-red-700'}`}>{row.person.status === 'activo' ? 'Persona activa' : 'Persona inactiva'}</span></button>)}
            </div>
          )}
          {selectedPerson && (
            <div className="rounded-lg border border-slate-200 p-4 space-y-3">
              <div className="flex items-start justify-between gap-3"><div><p className="font-semibold text-lg text-slate-900">{selectedPerson.person.firstName} {selectedPerson.person.lastName}</p><p className="text-sm text-slate-500">DNI {selectedPerson.person.dni}</p></div><button type="button" onClick={() => setSelectedPerson(null)} className="text-sm text-blue-800 font-semibold">Cambiar</button></div>
              {selectedPerson.person.status !== 'activo' ? <p className="rounded-lg bg-red-50 text-red-700 p-3 text-sm">La persona está inactiva. No se puede registrar el ingreso.</p> : entryType === 'campo_deportes' ? <button onClick={() => checkInPerson(selectedPerson.person.id)} disabled={busy} className="w-full bg-blue-900 text-white font-semibold px-3 py-3 rounded-lg disabled:opacity-50">Registrar ingreso al campo de deportes</button> : (
                <>
                  <div className="space-y-2">
                    {selectedPerson.permits.map((p) => <div key={p.permit.id} className="flex items-center justify-between gap-3 border-b border-slate-100 pb-2"><div><p className="text-sm font-medium">{p.plan.name}</p><p className="text-xs text-slate-500">{formatDateAR(p.permit.startDate)} — {formatDateAR(p.permit.endDate)}</p></div><span className={`text-xs font-semibold ${p.liveStatus === 'activo' ? 'text-emerald-700' : p.liveStatus === 'vencido' || p.liveStatus === 'anulado' ? 'text-red-700' : 'text-amber-700'}`}>{p.liveStatus}</span></div>)}
                    {selectedPerson.permits.length === 0 && <p className="text-sm text-slate-500">No tiene permisos registrados.</p>}
                  </div>
                  {selectedPerson.permits.some((p) => p.liveStatus === 'activo') ? <button onClick={() => checkInPerson(selectedPerson.person.id)} disabled={busy} className="w-full bg-emerald-600 text-white font-semibold px-3 py-3 rounded-lg disabled:opacity-50">Registrar ingreso a pileta</button> : <p className="rounded-lg bg-amber-50 text-amber-800 p-3 text-sm">No tiene un permiso vigente para ingresar a la pileta.</p>}
                </>
              )}
            </div>
          )}
        </div>
      )}
      {result && <ResultPanel result={result} entryType={entryType} onReset={reset} onForce={(personId) => checkInPerson(personId, true)} />}
    </div>
  )
}

// ============================================================
// SCANNER
// ============================================================

function Scanner({
  onCode,
  busy,
}: {
  onCode: (code: string) => void
  busy: boolean
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [active, setActive] = useState(false)
  const [manualPrefix, setManualPrefix] = useState<'SOC' | 'NOS' | 'NOC'>('SOC')
  const [manualSuffix, setManualSuffix] = useState('')

  const handleDetectedCode = useCallback(
    (code: string) => {
      if (!busy) {
        onCode(code)
      }
    },
    [busy, onCode],
  )

  useEffect(() => {
    if (!active) return

    let stream: MediaStream | null = null
    let stop = false
    let raf = 0

    async function start() {
      if (!('BarcodeDetector' in window)) {
        setError(
          'Este navegador no soporta escaneo automático de QR. Usá la carga manual del código o la búsqueda por DNI.',
        )
        return
      }

      try {
        stream =
          await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: 'environment',
            },
          })

        if (videoRef.current) {
          videoRef.current.srcObject = stream
          await videoRef.current.play()
        }

        // @ts-expect-error BarcodeDetector may not be in TS lib
        const detector = new window.BarcodeDetector({
          formats: ['qr_code'],
        })

        const tick = async () => {
          if (
            stop ||
            !videoRef.current
          ) {
            return
          }

          try {
            const codes =
              await detector.detect(
                videoRef.current,
              )

            if (
              codes.length > 0 &&
              !busy
            ) {
              handleDetectedCode(
                codes[0].rawValue,
              )
              return
            }
          } catch {
            // Ignorar errores transitorios de detección.
          }

          raf = requestAnimationFrame(tick)
        }

        raf = requestAnimationFrame(tick)
      } catch {
        setError(
          'No se pudo acceder a la cámara. Verificá los permisos del navegador.',
        )
      }
    }

    start()

    return () => {
      stop = true
      cancelAnimationFrame(raf)
      stream?.getTracks().forEach((t) =>
        t.stop(),
      )
    }
  }, [
    active,
    busy,
    handleDetectedCode,
  ])

  return (
    <div className="bg-white rounded-xl shadow-sm p-5 space-y-4">
      {!active ? (
        <button
          onClick={() => {
            setError(null)
            setActive(true)
          }}
          className="w-full flex flex-col items-center gap-2 py-10 border-2 border-dashed border-blue-300 rounded-xl text-blue-800"
        >
          <Camera className="w-10 h-10" />

          <span className="font-semibold">
            Activar cámara
          </span>
        </button>
      ) : (
        <div className="space-y-3">
          <video
            ref={videoRef}
            className="w-full rounded-lg bg-black aspect-square object-cover"
            muted
            playsInline
          />

          <button
            onClick={() =>
              setActive(false)
            }
            className="w-full flex items-center justify-center gap-2 py-2 text-sm text-slate-500 border border-slate-300 rounded-lg"
          >
            <CameraOff className="w-4 h-4" />
            Apagar cámara
          </button>
        </div>
      )}

      {error && (
        <p className="text-sm text-amber-700 bg-amber-50 rounded-lg p-3">
          {error}
        </p>
      )}

            <form
        onSubmit={(e) => {
          e.preventDefault()

          const suffix = manualSuffix
            .trim()
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '')

          if (suffix.length !== 4) {
            setError(
              'Ingresá exactamente 4 caracteres del código (letras o números).',
            )
            return
          }

          setError(null)
          handleDetectedCode(`${manualPrefix}-${suffix}`)
        }}
        className="pt-2 border-t border-slate-100 space-y-3"
      >
        <p className="text-xs text-slate-500 font-medium">
          O ingresá el código del permiso manualmente
        </p>

        <div className="flex flex-wrap gap-2">
          {(
            [
              { value: 'SOC' as const, label: 'SOC (socio)' },
              { value: 'NOS' as const, label: 'NOS (no socio)' },
              { value: 'NOC' as const, label: 'NOC (convenio)' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setManualPrefix(opt.value)}
              className={`px-3 py-2 rounded-lg text-xs font-semibold border ${
                manualPrefix === opt.value
                  ? 'bg-blue-900 text-white border-blue-900'
                  : 'bg-white text-slate-700 border-slate-300'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono font-bold text-blue-900 text-sm shrink-0">
            {manualPrefix}-
          </span>
          <input
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tracking-widest uppercase"
            placeholder="4 caracteres"
            maxLength={4}
            value={manualSuffix}
            onChange={(e) => {
              const v = e.target.value
                .toUpperCase()
                .replace(/[^A-Z0-9]/g, '')
                .slice(0, 4)
              setManualSuffix(v)
            }}
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
          />
          <button
            type="submit"
            disabled={busy}
            className="bg-slate-800 text-white px-3 py-2 rounded-lg text-sm font-semibold disabled:opacity-50"
          >
            Validar
          </button>
        </div>

        <p className="text-xs text-slate-400">
          Ejemplo: elegís NOS y escribís AB12 → se valida como NOS-AB12
        </p>
      </form>
    </div>
  )
}

// ============================================================
// RESULTADO
// ============================================================

function ResultPanel({
  result,
  entryType,
  onReset,
  onForce,
}: {
  result: Result
  entryType: EntryType
  onReset: () => void
  onForce: (personId: number) => void
}) {
  if (result.authorized) {
    const isCampo =
      entryType === 'campo_deportes'

    return (
      <div className="bg-emerald-50 border-2 border-emerald-500 rounded-xl p-6 text-center space-y-2">
        <CheckCircle2 className="w-16 h-16 text-emerald-600 mx-auto" />

        <p className="text-2xl font-bold text-emerald-700">
          INGRESO REGISTRADO
        </p>

        <p className="text-lg font-semibold">
          {result.person.firstName}{' '}
          {result.person.lastName}
        </p>

        <p className="text-sm text-slate-600">
          DNI {result.person.dni}
        </p>

        <div className="pt-2">
          <p className="font-bold text-slate-800">
            {isCampo
              ? '🏀 Campo de deportes'
              : '🏊 Pileta'}
          </p>

          {!isCampo &&
            result.plan &&
            result.permit && (
              <>
                <p className="text-sm text-slate-600">
                  {result.plan.name}
                </p>

                <p className="text-sm text-slate-600">
                  Válido hasta{' '}
                  {formatDateAR(
                    result.permit.endDate,
                  )}
                </p>
              </>
            )}
        </div>

        <button
          onClick={onReset}
          className="mt-4 w-full bg-emerald-600 text-white font-semibold py-3 rounded-lg"
        >
          Siguiente
        </button>
      </div>
    )
  }

  const reasonText: Record<
    string,
    string
  > = {
    no_person:
      'No se encontró una persona asociada a este código.',
    no_permit:
      'Esta persona no tiene ningún permiso registrado.',
    person_inactive:
      'La persona se encuentra inactiva.',
    expired:
      'El permiso está vencido.',
    not_valid_yet:
      'El permiso todavía no comenzó su vigencia.',
    cancelled:
      'El permiso está cancelado.',
    duplicate:
      'Ya se registró un ingreso reciente para esta persona.',
  }

  return (
    <div className="bg-red-50 border-2 border-red-500 rounded-xl p-6 text-center space-y-2">
      <XCircle className="w-16 h-16 text-red-600 mx-auto" />

      <p className="text-2xl font-bold text-red-700">
        INGRESO DENEGADO
      </p>

      {'person' in result &&
        result.person && (
          <p className="text-lg font-semibold">
            {result.person.firstName}{' '}
            {result.person.lastName}
          </p>
        )}

      <p className="text-sm text-slate-600">
        {reasonText[result.reason] ??
          'No se pudo autorizar el ingreso.'}
      </p>

      {result.reason === 'duplicate' &&
        'minutesAgo' in result && (
          <p className="text-xs text-slate-500">
            Último ingreso hace{' '}
            {result.minutesAgo} minuto(s).
          </p>
        )}

      <div className="flex gap-2 mt-4">
        {result.reason === 'duplicate' &&
          'person' in result &&
          result.person && (
            <button
              onClick={() =>
                onForce(result.person!.id)
              }
              className="flex-1 bg-amber-600 text-white font-semibold py-3 rounded-lg"
            >
              Autorizar de todos modos
            </button>
          )}

        <button
          onClick={onReset}
          className="flex-1 bg-slate-700 text-white font-semibold py-3 rounded-lg"
        >
          Siguiente
        </button>
      </div>
    </div>
  )
}
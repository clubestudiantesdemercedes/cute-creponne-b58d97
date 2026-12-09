import { createFileRoute, redirect } from '@tanstack/react-router'
import { useState, useEffect } from 'react'
import { Settings, Database, CheckCircle2, RotateCcw, AlertTriangle, FileSpreadsheet, ShieldCheck } from 'lucide-react'
import { seedDemoData } from '@/server/seed.functions'
import { resetTestEnvironment } from '@/server/reset.functions'
import { getCurrentUser } from '@/server/auth.functions'
import { previewBirthDateUpdate, confirmBirthDateUpdate } from '@/server/members.functions'
import { getSportsParentPlanConfig, setSportsParentPlanEnabled } from '@/server/sports-parent.functions'

export const Route = createFileRoute('/_app/config')({
  beforeLoad: async () => {
    const user = await getCurrentUser()
    if (!user) throw redirect({ to: '/login' })
    if (user.role !== 'admin') throw redirect({ to: '/' })
  },
  component: ConfigPage,
})

function ConfigPage() {
  const [status, setStatus] = useState<'idle' | 'loading' | 'done' | 'already'>('idle')
  const [resetStatus, setResetStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
  const [resetMessage, setResetMessage] = useState('')
  const [birthCsv, setBirthCsv] = useState('')
  const [birthFileName, setBirthFileName] = useState('')
  const [birthPreview, setBirthPreview] = useState<Awaited<ReturnType<typeof previewBirthDateUpdate>> | null>(null)
  const [birthStatus, setBirthStatus] = useState('')
  const [birthLoading, setBirthLoading] = useState(false)
  const [sportsParentEnabled, setSportsParentEnabled] = useState(false)
  const [sportsParentAvailable, setSportsParentAvailable] = useState(false)
  const [sportsParentPlanName, setSportsParentPlanName] = useState('Pase diario')
  const [sportsParentPrice, setSportsParentPrice] = useState<number | null>(null)
  const [sportsParentError, setSportsParentError] = useState('')
  const [sportsParentLoading, setSportsParentLoading] = useState(true)
  const [sportsParentSaving, setSportsParentSaving] = useState(false)

  async function refreshSportsParentConfig() {
    setSportsParentLoading(true)
    try {
      const config = await getSportsParentPlanConfig()
      setSportsParentEnabled(config.enabled)
      setSportsParentAvailable(config.available)
      setSportsParentPlanName(config.dailyPlan?.planName ?? 'Pase diario')
      setSportsParentPrice(config.dailyPlan?.price ?? null)
      setSportsParentError(config.configurationError ?? '')
    } catch (error) {
      setSportsParentError(error instanceof Error ? error.message : 'No se pudo consultar la configuración.')
    } finally {
      setSportsParentLoading(false)
    }
  }

  useEffect(() => { void refreshSportsParentConfig() }, [])

  async function toggleSportsParentPlan() {
    setSportsParentSaving(true)
    setSportsParentError('')
    try {
      const result = await setSportsParentPlanEnabled({ data: { enabled: !sportsParentEnabled } })
      setSportsParentEnabled(result.enabled)
      await refreshSportsParentConfig()
    } catch (error) {
      setSportsParentError(error instanceof Error ? error.message : 'No se pudo modificar la habilitación.')
    } finally {
      setSportsParentSaving(false)
    }
  }

  async function loadBirthDateFile(file?: File) {
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.csv')) {
      setBirthStatus('El archivo debe estar guardado en formato CSV.')
      return
    }
    const content = await file.text()
    setBirthCsv(content)
    setBirthFileName(file.name)
    setBirthPreview(null)
    setBirthStatus('')
  }

  async function runBirthDatePreview() {
    if (!birthCsv) return
    setBirthLoading(true)
    setBirthStatus('')
    try {
      const result = await previewBirthDateUpdate({ data: { csv: birthCsv } })
      setBirthPreview(result)
      setBirthStatus('Vista previa generada. Revisá los resultados antes de confirmar.')
    } catch (error) {
      setBirthStatus(error instanceof Error ? error.message : 'No se pudo analizar el archivo.')
    } finally {
      setBirthLoading(false)
    }
  }

  async function runBirthDateUpdate() {
    if (!birthCsv || !birthPreview || birthPreview.updateCount === 0) return
    const confirmed = window.confirm(
      `Se actualizarán exclusivamente las fechas de nacimiento de ${birthPreview.updateCount} socios existentes. No se modificarán otros datos. ¿Querés continuar?`,
    )
    if (!confirmed) return
    setBirthLoading(true)
    setBirthStatus('')
    try {
      const result = await confirmBirthDateUpdate({ data: { csv: birthCsv } })
      setBirthStatus(`Actualización completada: ${result.updated} fechas modificadas. ${result.skipped} filas omitidas.`)
      setBirthPreview(null)
      setBirthCsv('')
      setBirthFileName('')
    } catch (error) {
      setBirthStatus(error instanceof Error ? error.message : 'No se pudo completar la actualización.')
    } finally {
      setBirthLoading(false)
    }
  }

  async function runSeed() {
    setStatus('loading')

    try {
      const result = await seedDemoData()
      setStatus(result.alreadySeeded ? 'already' : 'done')
    } catch (error) {
      console.error(error)
      setStatus('already')
    }
  }

  async function runReset() {
    const confirmed = window.confirm(
      'ATENCIÓN: esta acción eliminará todos los datos de prueba.\n\n' +
        'Se borrarán personas, socios, familias, convenios, planes, tarifas, ventas, pagos, permisos, ingresos, cierres de caja y registros de auditoría.\n\n' +
        'El usuario administrador se conservará.\n\n' +
        '¿Querés continuar?',
    )

    if (!confirmed) return

    setResetStatus('loading')
    setResetMessage('')

    try {
      const result = await resetTestEnvironment()
      setResetStatus('done')
      setResetMessage(result.message)
    } catch (error) {
      console.error(error)
      setResetStatus('error')
      setResetMessage(
        error instanceof Error
          ? error.message
          : 'No se pudo reiniciar el entorno de prueba.',
      )
    }
  }

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
        <Settings className="w-6 h-6" /> Configuración
      </h1>

      <div className="bg-white rounded-xl shadow-sm p-5 space-y-3 border border-emerald-200">
        <h2 className="font-semibold flex items-center gap-2"><ShieldCheck className="w-5 h-5 text-emerald-700" /> Plan Padre deportista</h2>
        <p className="text-sm text-slate-600">Permite que padres de jugadores registrados como no socios compren el Pase diario al valor de socio. El permiso de pileta se genera con su QR habitual.</p>
        <div className="rounded-lg bg-slate-50 border p-3 text-sm">
          {sportsParentLoading ? 'Consultando plan y tarifa…' : sportsParentAvailable ? <><strong>{sportsParentPlanName}</strong><span className="block text-slate-600">Tarifa socio vigente: ${sportsParentPrice?.toLocaleString('es-AR')}</span></> : <span className="text-red-700">{sportsParentError || 'No se encontró un Pase diario activo con tarifa socio.'}</span>}
        </div>
        <button type="button" onClick={toggleSportsParentPlan} disabled={sportsParentLoading || sportsParentSaving || (!sportsParentAvailable && !sportsParentEnabled)} className={`rounded-lg px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50 ${sportsParentEnabled ? 'bg-red-700' : 'bg-emerald-700'}`}>
          {sportsParentSaving ? 'Guardando…' : sportsParentEnabled ? 'Deshabilitar Plan Padre deportista' : 'Habilitar Plan Padre deportista'}
        </button>
        <p className={`text-sm font-medium ${sportsParentEnabled ? 'text-emerald-700' : 'text-slate-500'}`}>{sportsParentEnabled ? 'Actualmente habilitado para ventas.' : 'Actualmente deshabilitado.'}</p>
        {sportsParentError && sportsParentAvailable && <p className="text-sm text-red-700">{sportsParentError}</p>}
      </div>

      <div className="bg-white rounded-xl shadow-sm p-5 space-y-3 border border-blue-200">
        <h2 className="font-semibold flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-blue-800" /> Herramientas de administración
        </h2>
        <div className="space-y-2">
          <h3 className="font-medium flex items-center gap-2">
            <FileSpreadsheet className="w-4 h-4" /> Actualización excepcional de fechas de nacimiento
          </h3>
          <p className="text-sm text-slate-600">
            Herramienta temporal para completar fechas de nacimiento de socios existentes. Subí un CSV con dos columnas: DNI y Fecha nacimiento. La búsqueda se realiza por DNI.
          </p>
          <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900">
            Solo se modifica la fecha de nacimiento. No crea socios ni altera nombres, DNI, número de socio, categoría, estado, contacto ni fecha de alta. Las fechas vacías se omiten.
          </div>
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={(event) => loadBirthDateFile(event.target.files?.[0])}
            className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:font-medium"
          />
          {birthFileName && <p className="text-xs text-slate-500">Archivo: {birthFileName}</p>}
          <button
            onClick={runBirthDatePreview}
            disabled={!birthCsv || birthLoading}
            className="bg-blue-900 disabled:opacity-50 text-white font-semibold px-4 py-2.5 rounded-lg text-sm"
          >
            {birthLoading ? 'Procesando...' : 'Analizar archivo y mostrar vista previa'}
          </button>
          {birthStatus && <p className="text-sm text-slate-700" role="status">{birthStatus}</p>}
          {birthPreview && (
            <div className="space-y-3 pt-2">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
                <div className="rounded-lg bg-emerald-50 p-2"><p className="text-xl font-bold text-emerald-800">{birthPreview.updateCount}</p><p className="text-xs text-emerald-800">A actualizar</p></div>
                <div className="rounded-lg bg-slate-100 p-2"><p className="text-xl font-bold">{birthPreview.unchangedCount}</p><p className="text-xs">Sin cambios</p></div>
                <div className="rounded-lg bg-slate-100 p-2"><p className="text-xl font-bold">{birthPreview.emptyCount}</p><p className="text-xs">Fecha vacía</p></div>
                <div className="rounded-lg bg-amber-50 p-2"><p className="text-xl font-bold text-amber-800">{birthPreview.notFoundCount}</p><p className="text-xs text-amber-800">No encontrados</p></div>
                <div className="rounded-lg bg-red-50 p-2"><p className="text-xl font-bold text-red-800">{birthPreview.errorCount}</p><p className="text-xs text-red-800">Errores</p></div>
              </div>
              <div className="max-h-80 overflow-auto border rounded-lg">
                <table className="w-full text-xs text-left">
                  <thead className="sticky top-0 bg-slate-100"><tr><th className="p-2">DNI</th><th className="p-2">Socio</th><th className="p-2">Fecha actual</th><th className="p-2">Nueva fecha</th><th className="p-2">Resultado</th></tr></thead>
                  <tbody>
                    {birthPreview.rows.map((row, index) => (
                      <tr key={index} className="border-t">
                        <td className="p-2 whitespace-nowrap">{row.dni}</td>
                        <td className="p-2">{row.lastName} {row.firstName}</td>
                        <td className="p-2 whitespace-nowrap">{row.currentBirthDate || '—'}</td>
                        <td className="p-2 whitespace-nowrap">{row.birthDate || '—'}</td>
                        <td className="p-2">{row.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button
                onClick={runBirthDateUpdate}
                disabled={birthLoading || birthPreview.updateCount === 0 || birthPreview.errorCount > 0}
                className="bg-emerald-700 disabled:opacity-50 text-white font-semibold px-4 py-2.5 rounded-lg text-sm"
              >
                Confirmar actualización de {birthPreview.updateCount} fechas
              </button>
              {birthPreview.errorCount > 0 && <p className="text-xs text-red-700">Corregí los errores del archivo antes de confirmar. Los DNI no encontrados y las fechas vacías se omiten.</p>}
            </div>
          )}
          <p className="text-xs text-slate-500">Formato recomendado: CSV UTF-8. Se admiten fechas DD/MM/AAAA, AAAA-MM-DD y fechas seriales de Excel.</p>
        </div>
      </div>

      <div className="bg-white rounded-xl shadow-sm p-5 space-y-2">
        <h2 className="font-semibold">Club</h2>

        <p className="text-sm text-slate-500">
          Club Atlético Estudiantes — Mercedes, Buenos Aires.
        </p>

        <p className="text-sm text-slate-500">
          Los planes, tarifas, convenios, usuarios y roles se administran desde sus
          respectivas secciones del menú (Planes y tarifas, Convenios, Usuarios).
        </p>
      </div>

      <div className="bg-white rounded-xl shadow-sm p-5 space-y-3">
        <h2 className="font-semibold flex items-center gap-2">
          <Database className="w-4 h-4" /> Datos de demostración
        </h2>

        <p className="text-sm text-slate-500">
          Carga usuarios, planes, tarifas, convenios, socios, no socios,
          beneficiarios, ventas e ingresos de ejemplo (con nombres y DNI ficticios)
          para poder probar el sistema. Esta acción solo tiene efecto si la base de
          datos está vacía.
        </p>

        <button
          onClick={runSeed}
          disabled={status === 'loading'}
          className="bg-blue-900 disabled:opacity-60 text-white font-semibold px-4 py-2.5 rounded-lg text-sm"
        >
          {status === 'loading'
            ? 'Cargando...'
            : 'Cargar datos de demostración'}
        </button>

        {status === 'done' && (
          <p className="flex items-center gap-1.5 text-emerald-700 text-sm font-medium">
            <CheckCircle2 className="w-4 h-4" />
            Datos de demostración cargados. Usuarios: admin / encargado / ingreso /
            consulta — contraseña: estudiantes2026
          </p>
        )}

        {status === 'already' && (
          <p className="text-amber-700 text-sm">
            Ya existen datos cargados; no se modificó nada.
          </p>
        )}
      </div>

      <div className="bg-white rounded-xl shadow-sm p-5 space-y-3 border border-red-200">
        <h2 className="font-semibold flex items-center gap-2 text-red-700">
          <AlertTriangle className="w-5 h-5" /> Entorno de prueba
        </h2>

        <p className="text-sm text-slate-600">
          Permite borrar todos los datos cargados durante las pruebas y comenzar
          nuevamente desde cero.
        </p>

        <div className="bg-red-50 border border-red-100 rounded-lg p-3">
          <p className="text-sm text-red-800 font-medium">
            Esta acción eliminará todos los datos operativos y de prueba.
          </p>

          <p className="text-xs text-red-700 mt-1">
            Se conservará únicamente el usuario administrador para que puedas
            volver a ingresar al sistema.
          </p>
        </div>

        <button
          onClick={runReset}
          disabled={resetStatus === 'loading'}
          className="flex items-center gap-2 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-semibold px-4 py-2.5 rounded-lg text-sm"
        >
          <RotateCcw className="w-4 h-4" />

          {resetStatus === 'loading'
            ? 'Reiniciando...'
            : 'Reiniciar entorno de prueba'}
        </button>

        {resetStatus === 'done' && (
          <p className="flex items-center gap-1.5 text-emerald-700 text-sm font-medium">
            <CheckCircle2 className="w-4 h-4" />
            {resetMessage}
          </p>
        )}

        {resetStatus === 'error' && (
          <p className="text-red-700 text-sm font-medium">
            {resetMessage}
          </p>
        )}
      </div>
    </div>
  )
}
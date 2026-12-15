import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { Search, Upload, History, CheckCircle2, AlertTriangle, Clock } from 'lucide-react'
import {
  searchMembershipPayments,
  getMembershipPaymentHistory,
  previewMembershipPaymentImport,
  confirmMembershipPaymentImport,
} from '@/server/membership-payments.functions'
import { formatARS } from '@/lib/format'
import { formatDateAR } from '@/lib/format'

export const Route = createFileRoute('/_app/control-cuotas')({
  component: MembershipPaymentsPage,
})

type SearchResults = Awaited<ReturnType<typeof searchMembershipPayments>>
type HistoryResult = Awaited<ReturnType<typeof getMembershipPaymentHistory>>
type PreviewResult = Awaited<ReturnType<typeof previewMembershipPaymentImport>>

function currentPeriodArgentina() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit',
  }).formatToParts(new Date())
  return `${parts.find((p) => p.type === 'year')!.value}-${parts.find((p) => p.type === 'month')!.value}`
}

function periodLabel(period: string) {
  const [year, month] = period.split('-')
  return `${month}/${year}`
}

function paymentStatus(period: string | null) {
  if (!period) return { label: 'Sin pagos registrados', detail: 'No hay pagos cargados para esta persona.', tone: 'slate' }
  const [year, month] = currentPeriodArgentina().split('-').map(Number)
  const currentIndex = year * 12 + month
  const [paidYear, paidMonth] = period.split('-').map(Number)
  const paidIndex = paidYear * 12 + paidMonth
  const difference = currentIndex - paidIndex
  if (difference <= 0) return { label: 'Al día según el último período registrado', detail: `Último período abonado: ${periodLabel(period)}.`, tone: 'emerald' }
  if (difference === 1) return { label: 'Atención', detail: `El último período abonado es ${periodLabel(period)}. Verificar el pago del mes actual.`, tone: 'amber' }
  return { label: 'Alerta', detail: `El último período abonado es ${periodLabel(period)}, anterior al mes pasado.`, tone: 'red' }
}

function MembershipPaymentsPage() {
  const { user } = Route.useRouteContext() as { user: { role: 'admin' | 'operador' } }
  const isAdmin = user?.role === 'admin'
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchResults>([])
  const [selected, setSelected] = useState<HistoryResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [fileName, setFileName] = useState('')
  const [csv, setCsv] = useState('')
  const [preview, setPreview] = useState<PreviewResult | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const [importMessage, setImportMessage] = useState('')

  async function runSearch(event: React.FormEvent) {
    event.preventDefault()
    if (!query.trim()) return
    setLoading(true); setError(''); setSelected(null)
    try {
      setResults(await searchMembershipPayments({ data: { query: query.trim() } }))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo realizar la búsqueda.')
    } finally { setLoading(false) }
  }

  async function openPerson(personId: number) {
    setLoading(true); setError('')
    try { setSelected(await getMembershipPaymentHistory({ data: { personId } })) }
    catch (err) { setError(err instanceof Error ? err.message : 'No se pudo cargar el historial.') }
    finally { setLoading(false) }
  }

  async function loadFile(file?: File) {
    if (!file) return
    setFileName(file.name); setCsv(await file.text()); setPreview(null); setImportMessage('')
  }

  async function runPreview() {
    if (!csv) return
    setImportBusy(true); setImportMessage('')
    try { setPreview(await previewMembershipPaymentImport({ data: { csv } })) }
    catch (err) { setImportMessage(err instanceof Error ? err.message : 'No se pudo analizar el archivo.') }
    finally { setImportBusy(false) }
  }

  async function runImport() {
    if (!csv || !preview || preview.errorCount || preview.notFoundCount) return
    setImportBusy(true); setImportMessage('')
    try {
      const result = await confirmMembershipPaymentImport({ data: { csv } })
      setImportMessage(`Importación finalizada: ${result.inserted} nuevos y ${result.updated} actualizados.`)
      setPreview(null); setCsv(''); setFileName('')
    } catch (err) {
      setImportMessage(err instanceof Error ? err.message : 'No se pudo completar la importación.')
    } finally { setImportBusy(false) }
  }

  const status = selected ? paymentStatus(selected.payments[0]?.period ?? null) : null

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Control de cuotas</h1>
        <p className="text-sm text-slate-500 mt-1">Consulta informativa del último período abonado y del historial de cobros. No administra deudas ni modifica caja o ventas.</p>
      </div>

      <form onSubmit={runSearch} className="bg-white rounded-xl shadow-sm p-4 space-y-3">
        <label className="block text-sm font-semibold text-slate-700" htmlFor="membership-search">Buscar socio por número de socio, apellido y nombre o DNI</label>
        <div className="flex flex-col sm:flex-row gap-2">
          <input id="membership-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Ingresá N° de socio, apellido y/o nombre, o DNI" className="flex-1 min-w-0 rounded-lg border border-slate-300 px-3 py-2.5" />
          <button disabled={loading || !query.trim()} className="flex items-center justify-center gap-2 rounded-lg bg-blue-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"><Search className="w-4 h-4" />{loading ? 'Buscando...' : 'Buscar'}</button>
        </div>
        <p className="text-xs text-slate-500">Podés ingresar el apellido, el nombre o ambos. Si buscás por DNI, el sistema identifica el número de socio relacionado y consulta sus pagos. Si aparecen varias personas, seleccioná la correcta.</p>
        {error && <p className="text-sm text-red-700">{error}</p>}
        {results.length > 0 && (
          <div className="divide-y border rounded-lg">
            {results.map((person) => {
              const state = paymentStatus(person.latestPayment?.period ?? null)
              return <button type="button" key={person.personId} onClick={() => void openPerson(person.personId)} className="w-full text-left p-3 hover:bg-slate-50 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <span><strong>{person.lastName}, {person.firstName}</strong><span className="block text-xs text-slate-500">Socio N° {person.memberNumber} · DNI {person.dni}</span></span>
                <span className="text-sm"><span className={state.tone === 'emerald' ? 'text-emerald-700' : state.tone === 'amber' ? 'text-amber-700' : state.tone === 'red' ? 'text-red-700' : 'text-slate-500'}>{state.label}</span><span className="block text-xs text-slate-500">Último período: {person.latestPayment?.period ? periodLabel(person.latestPayment.period) : 'Sin registros'}</span></span>
              </button>
            })}
          </div>
        )}
        {query.trim() && !loading && results.length === 0 && <p className="text-sm text-slate-500">No se encontraron socios con esos datos.</p>}
      </form>

      {selected && status && (
        <section className="bg-white rounded-xl shadow-sm p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div><h2 className="text-lg font-bold">{selected.person.lastName}, {selected.person.firstName}</h2><p className="text-sm text-slate-500">Socio N° {selected.person.memberNumber} · DNI {selected.person.dni}</p></div>
            <div className={`rounded-lg border p-3 ${status.tone === 'emerald' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : status.tone === 'amber' ? 'bg-amber-50 border-amber-200 text-amber-900' : status.tone === 'red' ? 'bg-red-50 border-red-200 text-red-800' : 'bg-slate-50 border-slate-200 text-slate-700'}`}>
              <p className="font-semibold flex items-center gap-2">{status.tone === 'emerald' ? <CheckCircle2 className="w-4 h-4" /> : status.tone === 'red' ? <AlertTriangle className="w-4 h-4" /> : <Clock className="w-4 h-4" />}{status.label}</p><p className="text-xs mt-1">{status.detail}</p>
            </div>
          </div>
          <div className="flex items-center gap-2"><History className="w-4 h-4 text-blue-900" /><h3 className="font-semibold">Últimos pagos registrados</h3></div>
          {selected.payments.length === 0 ? <p className="text-sm text-slate-500">Todavía no hay pagos importados para este socio.</p> : <div className="overflow-x-auto"><table className="w-full text-sm min-w-[620px]"><thead><tr className="text-left text-xs text-slate-500 border-b"><th className="py-2">Período abonado</th><th>Fecha de cobro</th><th>Importe</th><th>Forma de pago</th><th>Comprobante</th></tr></thead><tbody className="divide-y">{selected.payments.map((payment) => <tr key={payment.id}><td className="py-2 font-medium">{periodLabel(payment.period)}</td><td>{formatDateAR(payment.paymentDate)}</td><td>{formatARS(payment.amount)}</td><td className="capitalize">{payment.paymentMethod}</td><td>{payment.receiptNumber || '—'}</td></tr>)}</tbody></table></div>}
          <p className="text-xs text-slate-400">La clasificación es orientativa y se basa exclusivamente en el último período registrado, no representa un cálculo de deuda.</p>
        </section>
      )}

      {isAdmin && (
        <section className="bg-white rounded-xl shadow-sm p-4 sm:p-5 space-y-3">
          <div><h2 className="font-semibold flex items-center gap-2"><Upload className="w-4 h-4" /> Importar pagos</h2><p className="text-sm text-slate-500 mt-1">Disponible únicamente para el administrador general. Prepará el Excel y guardalo como CSV UTF-8 para importar. La conexión con Google Sheets se agregará en una etapa posterior.</p></div>
          <input type="file" accept=".csv,text/csv" onChange={(e) => void loadFile(e.target.files?.[0])} className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:font-medium" />
          {fileName && <p className="text-xs text-slate-500">Archivo: {fileName}</p>}
          <button type="button" onClick={() => void runPreview()} disabled={!csv || importBusy} className="rounded-lg bg-blue-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{importBusy ? 'Procesando...' : 'Analizar archivo'}</button>
          {importMessage && <p className="text-sm text-slate-700" role="status">{importMessage}</p>}
          {preview && <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-sm">
              <div className="rounded-lg bg-emerald-50 p-2"><strong className="block text-xl text-emerald-800">{preview.newCount}</strong><span className="text-xs">Nuevos</span></div>
              <div className="rounded-lg bg-blue-50 p-2"><strong className="block text-xl text-blue-800">{preview.updateCount}</strong><span className="text-xs">A actualizar</span></div>
              <div className="rounded-lg bg-amber-50 p-2"><strong className="block text-xl text-amber-800">{preview.notFoundCount}</strong><span className="text-xs">Socios no identificados</span></div>
              <div className="rounded-lg bg-red-50 p-2"><strong className="block text-xl text-red-800">{preview.errorCount}</strong><span className="text-xs">Errores</span></div>
            </div>
            <div className="max-h-72 overflow-auto border rounded-lg"><table className="w-full min-w-[700px] text-xs text-left"><thead className="sticky top-0 bg-slate-100"><tr><th className="p-2">Fila</th><th>DNI</th><th>Socio</th><th>Período</th><th>Importe</th><th>Resultado</th></tr></thead><tbody>{preview.rows.map((row) => <tr key={row.rowNumber} className="border-t"><td className="p-2">{row.rowNumber}</td><td>{row.dni}</td><td>{row.lastName}, {row.firstName}</td><td>{row.period || '—'}</td><td>{row.amount ? formatARS(row.amount) : '—'}</td><td>{row.message}</td></tr>)}</tbody></table></div>
            <button type="button" onClick={() => void runImport()} disabled={importBusy || preview.errorCount > 0 || preview.notFoundCount > 0 || preview.rows.length === 0} className="rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{importBusy ? 'Importando...' : 'Confirmar importación'}</button>
            {(preview.errorCount > 0 || preview.notFoundCount > 0) && <p className="text-xs text-red-700">Corregí el archivo y volvé a analizarlo antes de confirmar.</p>}
          </div>}
          <p className="text-xs text-slate-400">Columnas obligatorias: Fecha, DNI, Número de socio, Apellido, Nombre, Período, Importe y Forma de pago. Opcionales: Recibo y Observaciones. El período debe indicarse como MM/AAAA.</p>
        </section>
      )}
    </div>
  )
}

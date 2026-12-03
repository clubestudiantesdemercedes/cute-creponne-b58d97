import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { changeMyPassword } from '@/server/auth.functions'

export const Route = createFileRoute('/_app/mi-cuenta')({ component: MiCuentaPage })

function MiCuentaPage() {
  const [actual, setActual] = useState('')
  const [nueva, setNueva] = useState('')
  const [confirmacion, setConfirmacion] = useState('')
  const [error, setError] = useState('')
  const [mensaje, setMensaje] = useState('')
  const [guardando, setGuardando] = useState(false)

  async function guardar(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    setMensaje('')
    if (nueva !== confirmacion) {
      setError('Las contraseñas nuevas no coinciden.')
      return
    }
    setGuardando(true)
    try {
      await changeMyPassword({ data: { currentPassword: actual, newPassword: nueva, confirmPassword: confirmacion } })
      setActual('')
      setNueva('')
      setConfirmacion('')
      setMensaje('La contraseña se actualizó correctamente.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar la contraseña.')
    } finally {
      setGuardando(false)
    }
  }

  return <div className="max-w-xl mx-auto px-4 sm:px-6 py-6">
    <h1 className="text-2xl font-bold text-slate-900 mb-2">Mi cuenta</h1>
    <p className="text-sm text-slate-600 mb-5">Cambiar contraseña personal.</p>
    <form onSubmit={guardar} className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {mensaje && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{mensaje}</p>}
      <label className="block text-sm">Contraseña actual<input required autoComplete="current-password" type="password" value={actual} onChange={e => setActual(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label className="block text-sm">Nueva contraseña (mínimo 8 caracteres)<input required minLength={8} maxLength={128} autoComplete="new-password" type="password" value={nueva} onChange={e => setNueva(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label className="block text-sm">Confirmar nueva contraseña<input required minLength={8} maxLength={128} autoComplete="new-password" type="password" value={confirmacion} onChange={e => setConfirmacion(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <button disabled={guardando} className="rounded-lg bg-blue-900 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-60">{guardando ? 'Guardando...' : 'Actualizar contraseña'}</button>
      <p className="text-xs text-slate-500">Se verifica tu contraseña actual. El cambio queda auditado, pero nunca se almacena la contraseña en el historial.</p>
    </form>
  </div>
}

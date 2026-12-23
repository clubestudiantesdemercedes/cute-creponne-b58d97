# Sistema de Gestión de Natatorio — Club Atlético Estudiantes

Aplicación web para gestionar la temporada de pileta del Club Atlético Estudiantes (Mercedes, Buenos Aires): venta de pases a socios, no socios y beneficiarios de convenios, generación de permisos con código QR, control de ingreso, reportes, cierre de caja e importación de la base de socios.

## Funcionalidades principales

- **Venta rápida**: selección de tipo de persona (socio / no socio / convenio / deportista), búsqueda o alta de persona, selección de plan con precio automático, carga de varias personas en una misma venta y pago único.
- **Descuento familiar opcional**: en ventas con tres o más planes, el operador puede activar manualmente una casilla (desactivada por defecto). Los dos planes de mayor valor se cobran completos, el tercero recibe 50% de descuento y el cuarto y siguientes 75%; el beneficio se asigna a los planes de menor valor. No requiere registrar relaciones familiares y nunca se aplica a los ingresos al campo. El precio original, porcentaje e importe final quedan guardados por ítem.
- **Verificación de personas en ventas**: al seleccionar una persona se muestran sus datos de identidad en modo solo lectura (DNI, número de socio cuando corresponde, nombre, apellido y fecha de nacimiento). Teléfono, domicilio y correo electrónico se pueden corregir desde la misma pantalla; los cambios quedan guardados en la ficha y auditados. Para corregir datos de identidad, se debe contactar a Administración.
- **Ingreso al campo de deportes**: desde Ventas → No socio se puede registrar solo el ingreso o sumarlo a un plan de pileta en el mismo carrito. Tarifas: mayor $5.000; menor hasta 12 años inclusive y jubilado $2.500. Los convenios con beneficio sin cargo quedan registrados como exenciones. Cada cargo se vincula a la venta y no genera permisos ni QR de pileta. El acceso físico se confirma por separado desde Control de ingreso, únicamente después de verificar que la persona efectivamente pasa; los cobros pendientes y las exenciones quedan visibles para el operador.
- **Permisos y QR**: cada persona recibe un permiso individual con fechas de vigencia calculadas automáticamente y un código QR verificable. Si falta el teléfono de un beneficiario, puede cargarse y guardarse desde la confirmación de venta para habilitar el envío del permiso por WhatsApp.
- **Control de ingreso**: pantalla mobile-first para escanear el QR (usando la API `BarcodeDetector` del navegador) o buscar por DNI, con aviso de ingresos duplicados y bloqueo de permisos vencidos.
- **Control de cuotas (consulta informativa)**: búsqueda de socios por DNI, número de socio o apellido; muestra el último período abonado y hasta 24 cobros recientes. El estado es orientativo y se calcula por período cubierto respecto del mes actual en Argentina: período actual o posterior = al día, mes anterior = atención, dos o más meses anteriores = alerta. Solo el administrador general puede importar registros; operadores solo consultan. La importación acepta CSV UTF-8 exportado desde Excel y vincula cada fila exclusivamente por número de socio (no requiere DNI). Admite varios períodos abonados en una misma fecha, pero exige un único cobro por socio y período; muestra vista previa y actualiza el registro existente si se vuelve a importar ese mismo período. No genera deuda ni modifica caja, ventas, pagos de caja ni permisos. Google Sheets queda para una etapa posterior.

**Formato del archivo histórico de cuotas:** encabezados obligatorios `Fecha`, `NumeroSocio`, `Apellido`, `Nombre`, `Periodo`, `Importe`, `FormaDePago`. `Recibo` y `Observaciones` son opcionales. No incluir DNI: la identificación se realiza por número de socio. Fecha en `DD/MM/AAAA`; período en `MM/AAAA` o `AAAA-MM`; importe numérico en pesos; forma de pago `Efectivo` o `Transferencia`. Una fila representa un socio y un período. Se pueden repetir fechas para distintos períodos, pero no cargar dos filas del mismo socio para el mismo período.
- **Socios**: importación masiva desde CSV/Excel (con vista previa de nuevos/actualizados/errores), fecha de alta, categoría y búsqueda por número de socio o DNI.\n- **Herramienta temporal de administración**: desde Configuración, solo el administrador general puede actualizar masivamente fechas de nacimiento mediante CSV con DNI y fecha. La vista previa identifica socios existentes, duplicados, fechas inválidas y DNI no encontrados. La confirmación modifica exclusivamente `people.birth_date`, no crea socios y registra cada cambio en auditoría. Las fechas vacías y los DNI no encontrados se omiten.
- **Convenios**: administración de convenios con empresas, sindicatos o instituciones, y sus beneficiarios y tarifas propias.
- **Planes y tarifas**: configuración de planes (diario, semanal, mensual, temporada) y tarifas por tipo de condición, sin precios fijos en el código. Para no socios, el jubilado abona el 50% de la tarifa general de no socio; el menor de hasta 12 años también abona el 50%. En socios se conserva la tarifa de deportista/menor para jubilados según la configuración vigente.
- **Anulación de ventas**: motivo clasificado, notas opcionales, registro de quién anuló y cuándo; se anulan pagos y permisos asociados.
- **Corrección del medio de pago**: desde el detalle de una venta no anulada, administración o el operador que la registró puede corregir el medio de pago de cualquier fecha (efectivo, tarjeta/POSNET, Mercado Pago/QR, transferencia u otro). Se actualizan la venta y sus pagos confirmados sin modificar importe, fecha, recibo, personas ni permisos; se exige un motivo y queda un historial auditable con usuario, fecha y medios anterior/nuevo.
- **Reportes y exportación**: ventas, ingresos, convenios y vencimientos de permisos, exportables a CSV.
- **Cierre de caja**: totales diarios por método de pago, con cierre definitivo habilitado solo para administradores.
- **PWA**: instalable en el dispositivo (pantalla de inicio), con service worker, página offline y aviso de actualizaciones.

## Roles

| Rol | Descripción |
|---|---|
| `admin` | Administrador general: acceso completo (usuarios, planes, convenios, caja, configuración). |
| `operador` | Operaciones diarias: ventas, confirmación de ingresos al campo, ingreso a pileta, personas, socios y reportes. |
| `guardavidas` | Control de ingresos a pileta y funciones habilitadas para ese perfil. |

## Stack técnico

- [TanStack Start](https://tanstack.com/start) (React 19) con ruteo basado en archivos
- Tailwind CSS v4
- Netlify Database (Postgres) + Drizzle ORM
- Autenticación por cookie de sesión firmada (sin dependencias externas)
- PWA (manifest + service worker)
- Despliegue en Netlify

## Desarrollo local

```bash
pnpm install
pnpm dev
```

### Variables de entorno

- `SESSION_SECRET`: clave usada para firmar la cookie de sesión. **Obligatoria en producción**. Por compatibilidad también se reconoce la variable histórica `session_secret`; se recomienda migrar a la clave en mayúsculas. Si falta en producción, la aplicación no inicia. Nunca compartir esta clave ni guardarla en GitHub.
- La conexión a la base de datos la provee automáticamente Netlify Database (Netlify DB) al vincular el sitio; no requiere configuración manual en local si se usa `netlify dev`.

### Comprobantes automáticos por correo

Al confirmar una venta que contiene planes de pileta, el sistema prepara un envío por cada dirección válida y única de las personas incluidas en esos planes. Cada destinatario recibe su propio correo con el comprobante de los planes de la venta, importes, vigencias y los QR reales de todos los permisos, aunque otros integrantes no tengan correo. Las ventas compuestas únicamente por ingresos al campo no generan correo; si el ingreso al campo se agrega a una venta con plan, el correo sí se envía, aunque el detalle del cargo de campo no aparece discriminado como ítem en el cuerpo del comprobante.

La entrega es independiente de la venta: un error al preparar la cola o enviar un correo no revierte la venta ni los permisos. Los estados por destinatario son `pendiente`, `procesando`, `enviado`, `fallido` y `en_revision`. Los pendientes y fallidos se pueden reintentar desde la confirmación o desde el detalle de la venta en Reportes. Un resultado incierto (por ejemplo, pérdida de conexión después de enviar) exige revisar Gmail > Enviados antes de autorizar un reintento, para reducir el riesgo de duplicados.

Configuración requerida en los secretos del entorno de Netlify (solo servidor), para el relay de Google Apps Script:

- `APPS_SCRIPT_EMAIL_URL`: URL de implementación web de Apps Script terminada en `/exec`.
- `APPS_SCRIPT_SHARED_TOKEN`: token compartido que debe coincidir con el configurado en las propiedades del proyecto Apps Script.

La cuenta Gmail que ejecuta el Apps Script debe tener permiso para enviar los correos. Si estas variables faltan o el servicio de correo falla, la venta y sus permisos se conservan: los comprobantes quedan pendientes/fallidos para revisión y reintento. Nunca guardar el token en GitHub, en variables públicas del frontend ni compartirlo por chat.

Pruebas unitarias de la lógica de destinatarios y clasificación de fallos (Node 22 o superior):

```bash
pnpm test:emails
```

### Base de datos

El esquema vive en `db/schema.ts`. Ante cualquier cambio, generar una migración con:

```bash
npx drizzle-kit generate --name <nombre_del_cambio>
```

Las migraciones se almacenan en `netlify/database/migrations/`. El proyecto documenta la aplicación automática al desplegar mediante Netlify Database; antes de un despliegue que incorpore una migración nueva, verificar en el deploy log de Netlify que la migración haya sido aplicada correctamente. No ejecutar SQL manual en producción sin respaldo y procedimiento de recuperación.


### Plan Padre deportista

- La habilitación se administra desde Configuración y solo puede modificarla el administrador general.
- En Ventas → No socios aparece una acción específica cuando está habilitada.
- Usa el plan activo “Pase diario” de un día y su tarifa vigente de socio; no mantiene un importe duplicado.
- El backend valida la habilitación, que la persona sea no socia y que se venda ese plan exacto. No aplica descuentos familiares.
- Genera el permiso QR habitual y registra el ítem como Padre deportista en los reportes de ventas y permisos.
- La habilitación queda desactivada por defecto.

### Datos de demostración

Desde **Configuración → Cargar datos de demostración** se pueden cargar usuarios, planes, tarifas, convenios, socios, no socios, beneficiarios, ventas e ingresos de ejemplo (nombres y DNI ficticios). La acción es segura de ejecutar una sola vez: si ya existen usuarios cargados, no hace nada.

Usuarios de demostración (contraseña `estudiantes2026` para todos):

| Usuario | Rol |
|---|---|
| `admin` | Administrador |
| `operador` | Operador |

Ver `AGENTS.md` para el detalle de la arquitectura y decisiones de diseño.

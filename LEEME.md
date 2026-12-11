# Intramet · Operaciones de planta

Aplicación web de Intramet enfocada en **Calidad** y su vínculo con **Producción**, unidas por número de OPP:

| Pestaña | Qué tiene |
|---|---|
| Panel | Indicadores y alertas de Calidad y Producción |
| Reunión del mes | Quién tuvo más observaciones, quién retiene el Check List tras la salida, citados a la reunión, Pareto y PDF para imprimir |
| Mi trabajo | Tus tareas y recordatorios, y la revisión semanal con el asistente IA |
| Producción | Programa de planta, etapas, hitos y responsables |
| Check List y PDI | Entrega de Check List y PDI por OPP |
| Chasis | Entrada y salida del chasis, días en planta, días hasta entregar el Check List y alertas rojas |
| Observaciones | Observaciones, responsables, plazos de subsanación, 6M, 5 porqués y acción correctiva |
| Herramientas | Pareto, Ishikawa (6M) con 5 porqués y tablero PDCA |
| Auditorías | Auditorías realizadas y negativas a ser auditados |
| Personal | Qué OPP trabajó cada persona |
| Firma de pago | A quién firmar según la devolución de sus Check List y PDI |
| Usuarios | Solo administradores: accesos, solicitudes, direcciones y base de datos SQL |

Los datos se guardan en una **base de datos SQL** y la página se puede **instalar como app en el celular**.

El código es tuyo: puedes modificarlo, instalarlo en la red de la empresa o publicarlo donde quieras.

## Qué hay en la carpeta

| Archivo | Para qué sirve |
|---|---|
| `app.js` | El servidor: controla usuarios y permisos, guarda los datos en SQL y conecta el asistente IA. Lo usan esta PC y Vercel. |
| `server.js` | Enciende `app.js` en esta PC (`npm start`). |
| `api/index.js`, `vercel.json` | Lo que usa Vercel para publicar la página en internet. |
| `lib/store.js` | Conexión con la base: el archivo de esta PC o Turso en la nube. |
| `scripts/subir-datos-a-turso.js` | Copia una sola vez los datos de esta PC a Turso (`npm run subir-datos`). |
| `public/index.html` | La página completa (diseño, pestañas, cálculos y reglas). |
| `public/claude-runtime.js` | Conecta la página con el servidor y trae los cambios de los demás cada pocos segundos. |
| `public/manifest.webmanifest`, `public/sw.js`, `public/icon-*.png` | Lo que convierte la página en app instalable en el celular. |
| `data/intramet.db` | **Tus datos**, en SQL (SQLite). Se crea solo la primera vez que enciendes el servidor. |
| `data/db.json` | Datos iniciales. Solo se leen la primera vez, para llenar la base SQL. Después ya no se usan. |
| `data/respaldos/` | Se crea solo: una copia de la base por día (`intramet-AAAA-MM-DD.db`). |
| `.env.example` | Plantilla de configuración (puerto, contraseña inicial del administrador, clave del asistente). |

## 1. Instalar (una sola vez)

1. Instala **Node.js LTS** desde https://nodejs.org (siguiente, siguiente, finalizar). Se necesita la versión **22.13 o superior**: la base de datos SQL viene incluida en Node, no hay que instalar nada más. Si tenías una versión anterior, instala la nueva encima.
2. Abre la carpeta `intramet-calidad` en **Visual Studio Code** (Archivo → Abrir carpeta).
3. Abre la terminal de VS Code (Terminal → Nueva terminal) y escribe:

   ```
   npm install
   ```

4. Copia el archivo `.env.example` y renombra la copia como `.env`. Ábrelo y completa lo que necesites (todo es opcional).

## 2. Encender la aplicación

En la terminal de VS Code:

```
npm start
```

Verás algo así:

```
Intramet funcionando:
  En esta PC:      http://localhost:3000
  En la red local: http://192.168.1.25:3000
  Base de datos:   SQL · ...\data\intramet.db
```

**Si ya usabas la versión anterior** (la que guardaba en `data/db.json`): antes de encender por primera vez, copia tu `data/db.json` antiguo sobre el de esta carpeta. Al arrancar, el servidor pasa todos tus datos y usuarios a la base SQL. Cada persona tendrá que volver a iniciar sesión una vez.

- **En tu PC:** abre `http://localhost:3000` en el navegador.
- **Otras PC o celulares de la empresa (misma red):** abren la dirección de "En la red local". Todos ven los mismos datos y los cambios aparecen al instante en todas las pantallas.

Si las otras PC no pueden entrar, permite el puerto 3000 en el Firewall de Windows (Windows te lo pregunta la primera vez: marca "Redes privadas" y acepta).

La aplicación funciona mientras la terminal esté abierta. Para que esté siempre disponible, déjala corriendo en una PC que permanezca encendida, o instálala en un servidor de la empresa.

## 3. Asistente IA (opcional)

El asistente usa Claude, de Anthropic, y necesita una clave de API propia:

1. Crea una cuenta en https://platform.claude.com y genera una clave de API (tiene costo por uso).
2. Pégala en `.env`: `ANTHROPIC_API_KEY=sk-ant-...`
3. Apaga (Ctrl+C) y vuelve a encender con `npm start`.

Sin la clave, todo funciona menos la pestaña Asistente IA. La clave queda solo en el servidor; nunca se envía al navegador.

## 4. Entrar con correo y contraseña

**La primera vez** que abres la página aparece **Crear administrador**: escribe tu nombre, tu correo y una contraseña (mínimo 8 caracteres). Desde entonces entras con ese correo. Hazlo apenas instales la aplicación, porque el primero que abra la página crea el administrador.

Si prefieres, pon `ADMIN_EMAIL` y `ADMIN_PASSWORD` en `.env` antes de encender por primera vez: el servidor crea ese administrador solo.

**Si vienes de la versión anterior** (usuario `admin`): entra como antes y, en el menú de tu nombre, usa **Registrar mi correo de acceso**. Desde ese momento entras con tu correo.

**Dar acceso al personal.** Hay dos formas:

1. **La persona lo solicita:** en la pantalla de entrada toca **Solicitar acceso**, escribe su nombre, correo, cargo y una contraseña. Te aparece en **Usuarios → Solicitudes de acceso** (y en Mi trabajo como tarea): eliges su perfil y pulsas **Dar acceso**, o **Rechazar**. Hasta que no la apruebes, no puede entrar.
2. **Tú la registras:** en **Usuarios → Registrar persona** completas sus datos y su perfil, y le envías su **enlace personal** (copiar, mensaje listo o WhatsApp). Al abrirlo crea su contraseña. El enlace sirve una sola vez; **Nuevo enlace** invalida el anterior y sirve también si alguien olvidó su contraseña.

| Perfil | Edita |
|---|---|
| Administrador | Todo, incluidos los usuarios |
| Jefe de planta | Producción |
| Calidad | Check List, PDI, chasis, observaciones y auditorías |
| Calidad y firma de pago | Lo de Calidad, más Firma de pago y el personal |
| Pagos / RR. HH. | Firma de pago, personal, reglas y catálogo |
| Gerencia / Técnico (solo ver) | Nada: solo consultan |

Todos pueden **ver** todas las pestañas, el Panel y el asistente; en la tabla de usuarios puedes ajustar área por área. El servidor revisa el permiso en cada cambio, así que nadie puede modificar un área que no le corresponde. Las contraseñas se guardan cifradas en una tabla aparte. El DNI y el celular solo los ve el administrador. Para bloquear a alguien, cambia su estado a "Bloqueado".

## 5. La base de datos SQL

Los datos están en `data/intramet.db`, un archivo **SQLite**: es SQL estándar y no necesita instalar un servidor de base de datos.

**Desde la propia página** (pestaña Usuarios → Base de datos SQL, solo administradores) puedes:

- Ver cuántos registros hay y la fecha del último respaldo.
- Descargar cada tabla en **CSV para Excel o Power BI** (se abre directo en Excel, con tildes y en columnas).
- Escribir una **consulta SQL** de solo lectura y ver el resultado. No se puede modificar ni borrar nada desde ahí, ni consultar contraseñas o tareas privadas.
- **Descargar una copia de la base (.db)**, sin contraseñas ni tareas privadas.

**Para abrir la base en tu PC** instala gratis **DB Browser for SQLite** (https://sqlitebrowser.org), abre `data/intramet.db` y entra a la pestaña "Ejecutar SQL". También puedes conectarlo a Excel o Power BI con un conector ODBC de SQLite.

Cada registro se guarda como una fila de la tabla `documentos` (colección, id y contenido). Para consultar en columnas normales usa estas **vistas**, que ya vienen creadas:

| Vista | Contenido |
|---|---|
| `v_opp` | OPP: marca, modelo, color, llegada y salida del chasis |
| `v_opp_items` | Cada Check List y PDI de cada OPP: estado D-E-A, fechas y responsable |
| `v_observaciones` | Observaciones: OPP, ítem, responsable, fechas y motivo |
| `v_auditorias` | Auditorías: fecha, área, persona, resultado, quién se negó y motivo |
| `v_personal` | Personal: especialidad y si se le firma |
| `v_produccion`, `v_produccion_etapas` | Programa de producción y fechas plan/real de cada etapa |
| `v_usuarios`, `v_tareas` | Usuarios (sin contraseñas) y tareas |

Los datos anteriores de FDV, Posventa y Acuerdos siguen guardados en la base como archivo (vistas `v_fdv_piezas`, `v_posventa`, `v_posventa_reclamos` y `v_acuerdos`), aunque esas pestañas ya no se muestran.

Ejemplos:

```sql
-- Check List y PDI sin completar, por responsable
SELECT responsable, COUNT(*) AS pendientes
FROM v_opp_items WHERE estado_dea IN (1, 2) GROUP BY responsable ORDER BY pendientes DESC;

-- Áreas que más se niegan a la auditoría
SELECT area, COUNT(*) AS negativas FROM v_auditorias WHERE resultado = 'Rechazada' GROUP BY area ORDER BY negativas DESC;

-- Días entre la llegada del chasis y la devolución de cada documento
SELECT i.opp, i.item, i.responsable, julianday(i.fecha_recepcion) - julianday(o.chasis_llegada) AS dias
FROM v_opp_items i JOIN v_opp o ON o.opp = i.opp WHERE i.fecha_recepcion IS NOT NULL AND o.chasis_llegada IS NOT NULL;
```

Usa el programa solo para **consultar**. Los cambios hazlos desde la página: el servidor mantiene una copia en memoria y no se entera de lo que modifiques a mano mientras está encendido.

**Respaldos**

- Cada día se guarda una copia de la base en `data/respaldos/`.
- En el menú de tu usuario, **Descargar respaldo de los datos** (solo administradores) baja los datos compartidos en un archivo.
- Para restaurar: apaga el servidor, borra `intramet.db`, `intramet.db-shm` e `intramet.db-wal` de la carpeta `data`, copia ahí el respaldo con el nombre `intramet.db` y vuelve a encender.

Si la empresa exige otro motor (SQL Server, MySQL o PostgreSQL), los datos se pueden pasar: las vistas dan el mismo contenido en tablas normales.

## 6. Usarla como app en el celular

La misma página funciona como aplicación: se instala con su icono, abre a pantalla completa y muestra los mismos datos que la web, al instante.

- **Android (Chrome):** abre la página, toca tu nombre y luego **Instalar como app en este equipo**. O usa el menú ⋮ → "Agregar a pantalla principal".
- **iPhone (Safari):** botón Compartir → "Agregar a inicio".

Para que se instale como app completa, la página debe abrirse con **https** (sección 8, opción B). Dentro de la red de la empresa, con la dirección `http://192.168...`, el celular igual la abre en el navegador y permite crear el acceso directo, pero Android no la trata como app completa.

## 7. Firma de pago

Se enfoca en la **entrega y devolución de Check List y PDI**:

- Solo cuentan los documentos que tienen **responsable y fecha de entrega** al operador. Lo que no tiene fecha **no se vincula a nadie** y no retiene a nadie. La página avisa cuántos están así.
- Por cada persona: cuántos recibió, cuántos devolvió, cuántos tiene por devolver, cuántos figuran devueltos sin fecha de devolución, cuántos pasaron el plazo, sus observaciones pendientes y su promedio de días de devolución. **Ver** muestra el detalle documento por documento.
- Decisión: **Firmar pago**, **Firma parcial**, **Retener** o **En proceso**. Ya no hay contratos, márgenes ni montos.
- Las reglas (plazos, exigir fecha de devolución, pagar solo con OPP completada, pago parcial) se cambian en la misma pestaña.

## 8. Entrar desde cualquier lugar

Una dirección como `192.168.1.25` es **de la red local**: funciona solo con equipos conectados al wifi o la red de la planta. Fuera de la planta no existe. Cada número de una dirección IP va de 0 a 255, por eso una dirección como "192.35.3696.3" no es válida.

En **Usuarios → Cómo entrar desde otros equipos** la página muestra las direcciones reales de este servidor, con un botón para copiarlas.

**Primero, fija la dirección en la planta.** En el router, reserva una IP para la PC del servidor (opción "DHCP reservado" o "IP fija"). Así la dirección `192.168…` no cambia cuando la PC se reinicia.

Después elige una de estas opciones:

**A. Tailscale (recomendada, gratis y privada).** Crea una red privada entre tus equipos: cada uno recibe una dirección fija que empieza con `100.` y funciona desde cualquier lugar (planta, casa, datos del celular).

1. Crea una cuenta en https://tailscale.com e instala Tailscale en la PC del servidor. Inicia sesión.
2. Instala la app Tailscale en tu celular y en el de cada persona, e inicia sesión con la misma cuenta (o invítalos desde el panel de Tailscale).
3. La página mostrará una dirección como `http://100.101.102.103:3000`. Esa es la que usas en todas partes.

Solo entran los equipos que tú autorices en Tailscale, y además cada persona necesita su correo y contraseña. No hay que abrir puertos en el router.

**B. Cloudflare Tunnel (si quieres una dirección web con https).** Da una dirección del tipo `https://intramet.tu-dominio.com`, que abre desde cualquier navegador sin instalar nada y permite instalar la app completa en el celular. Necesita un dominio propio (desde unos USD 10 al año) y la herramienta `cloudflared` en la PC del servidor. Después pon esa dirección en `.env` como `PUBLIC_URL`: los enlaces de invitación la usarán.

**C. Abrir el puerto en el router.** No lo recomiendo: deja la página expuesta a todo internet sin https.

En todos los casos, la PC del servidor debe estar **encendida** y con `npm start` funcionando. Si quieres que esté disponible siempre sin una PC encendida, usa un servicio en la nube (sección 9).

## 9. Publicar en internet: Vercel + Turso (gratis, funciona con la laptop apagada)

- **Vercel** muestra la página y atiende al servidor (`api/index.js`).
- **Turso** guarda los datos en la nube: es SQLite, el mismo SQL y las mismas vistas que en esta PC.

Los dos tienen plan gratuito. La página revisa los cambios de los demás cada 15 segundos (y al volver a la pestaña).

**A. Crear la base en Turso (una vez)**

1. Entra a https://turso.tech y crea una cuenta (puedes usar tu cuenta de GitHub).
2. Crea una base de datos (**Create Database**). Nombre: `intramet`. Región: la más cercana (por ejemplo, *AWS us-east-1*).
3. Copia la **URL** de la base (empieza con `libsql://`).
4. Crea una clave: **Create Token** (o *Generate Token*) → sin vencimiento, permiso de lectura y escritura. Cópiala.

**B. Pasar tus datos de esta PC a Turso (una vez)**

1. En el archivo `.env` de esta PC escribe:
   ```
   TURSO_DATABASE_URL=libsql://intramet-....turso.io
   TURSO_AUTH_TOKEN=la-clave-que-copiaste
   ```
2. En la terminal: `npm run subir-datos`. Copia OPP, observaciones, personal, usuarios (con sus contraseñas cifradas) y tareas. Tus datos de esta PC no se tocan.

Desde ese momento, si enciendes `npm start` con esas dos líneas en `.env`, esta PC también trabaja sobre la base de internet. Para volver a la base de la PC, borra las dos líneas.

**C. Publicar en Vercel**

1. En https://vercel.com/new → **Import Git Repository** → elige `Herramienta_de_Control` → **Import**. (No uses "Clone": crea otro repositorio.)
2. **Framework Preset:** *Other*. No cambies nada más.
3. En **Environment Variables** agrega `TURSO_DATABASE_URL` y `TURSO_AUTH_TOKEN` (los mismos del paso B). Si usas el asistente, también `ANTHROPIC_API_KEY`.
4. **Deploy**. Vercel te da una dirección como `https://herramienta-de-control.vercel.app`. Ponla también como `PUBLIC_URL` en las variables de Vercel (para los enlaces de invitación) y vuelve a publicar (**Redeploy**).

Cada vez que subes cambios a GitHub (Push origin en GitHub Desktop), Vercel publica la nueva versión solo.

**D. Correo para "¿Olvidaste tu contraseña?" (código de 6 números)**

1. Usa un Gmail de la empresa. En https://myaccount.google.com/security activa la **Verificación en 2 pasos**.
2. Entra a https://myaccount.google.com/apppasswords, escribe el nombre `Intramet` y pulsa **Crear**. Google muestra una contraseña de 16 letras: cópiala.
3. Agrega en Vercel (Environment Variables) y en `.env`: `GMAIL_USER` (el Gmail) y `GMAIL_APP_PASSWORD` (las 16 letras). Luego **Redeploy**.

Sin estas variables, "¿Olvidaste tu contraseña?" envía el pedido al administrador, que da una contraseña nueva desde **Usuarios**.

**Importante**

- Nunca subas `.env` a GitHub: tiene la clave de tu base. El `.gitignore` ya lo evita.
- Respaldo en la nube: menú de tu usuario → **Descargar respaldo de los datos** (archivo JSON). Hazlo cada semana.
- En internet no existe "Descargar copia de la base (.db)"; usa las tablas en CSV o el respaldo.

Para guardar tu código con historial de cambios, súbelo a GitHub. El archivo `.gitignore` ya evita subir `.env` (tu clave y tu contraseña), la base de datos y `data/db.json`.

## Cambiar cosas

- **Textos, colores y pestañas:** `public/index.html`. Los colores están al inicio, en `:root { --accent: ... }`.
- **Reglas de firma, plazos y catálogo:** se editan desde la propia página (pestaña Firma de pago).
- **Modelo del asistente:** `CLAUDE_MODEL` en `.env`.

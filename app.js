// Intramet: la aplicación del servidor. Sirve la página, controla quién entra y qué puede modificar
// cada usuario, guarda los datos en SQL y atiende el asistente IA.
// Funciona igual en esta PC (server.js, archivo data/intramet.db) y en la nube (Vercel + Turso):
// no guarda nada en memoria entre pedidos; todo se lee y se escribe en la base de datos.
require("dotenv").config();
const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const Anthropic = require("@anthropic-ai/sdk");
const { crearStore } = require("./lib/store");
const { crearCorreo, correoCodigo } = require("./lib/correo");
const correo = crearCorreo();

const PORT = Number(process.env.PORT) || 3000;
const COLS = ["opps", "observaciones", "personal", "acuerdos", "fdv", "posventa", "produccion", "auditorias", "usuarios", "config"];
// Colecciones privadas: cada usuario solo recibe y modifica las suyas (tareas y revisión semanal).
const PRIV = ["mis_tareas", "mis_semanas"];
const ID_RE = /^[A-Za-z0-9_\-.~:@+]{1,120}$/;
const SESSION_DAYS = 30;

// Si falta la configuración de la base (por ejemplo en Vercel), la página muestra el motivo en vez de caerse.
let errorConfig = null;
const store = (() => { try { return crearStore(); } catch (e) { errorConfig = e; e.publico = true; return { tipo: "turso", descripcion: "sin configurar" }; } })();
const EN_NUBE = store.tipo === "turso";
const DATA_DIR = store.archivo ? path.dirname(store.archivo) : null;
const SEED_FILE = process.env.DATA_FILE || path.join(__dirname, "data", "db.json");
const BACKUP_DIR = DATA_DIR ? path.join(DATA_DIR, "respaldos") : null;

/* ---------- permisos ----------
   Todos los usuarios ven todos los datos; solo modifican las áreas con permiso "editar". */
const MODS = ["calidad", "fdv", "produccion", "posventa", "pago", "acuerdos", "usuarios"];
const COL_MOD = { opps: "calidad", observaciones: "calidad", fdv: "fdv", produccion: "produccion", posventa: "posventa", personal: "pago", acuerdos: "acuerdos", usuarios: "usuarios", auditorias: "calidad" };
// config/series (letra de la serie de OPP del año) solo la cambia el administrador.
const docMod = (col, id) => col === "config" ? ({ fdvPlantillas: "fdv", record: "produccion", alertas: "calidad", series: "usuarios", vistas: "usuarios" }[id] || "pago") : COL_MOD[col];
const allPerms = v => Object.fromEntries(MODS.map(m => [m, v]));

/* ---------- estructura de la base ----------
   Cada registro es una fila de "documentos" (colección, id y el contenido en JSON).
   "cambios" anota cada modificación para que las pantallas abiertas se actualicen solas.
   Las vistas v_* muestran los datos en columnas, para consultarlos con SQL, Excel o Power BI. */
const ESQUEMA = `
  CREATE TABLE IF NOT EXISTS documentos (coleccion TEXT NOT NULL, id TEXT NOT NULL, datos TEXT NOT NULL, actualizado TEXT NOT NULL DEFAULT (datetime('now','localtime')), PRIMARY KEY (coleccion, id)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS privados (usuario TEXT NOT NULL, coleccion TEXT NOT NULL, id TEXT NOT NULL, datos TEXT NOT NULL, actualizado TEXT NOT NULL DEFAULT (datetime('now','localtime')), PRIMARY KEY (usuario, coleccion, id)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS sesiones (sid TEXT PRIMARY KEY, usuario TEXT NOT NULL, expira INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS credenciales (usuario TEXT PRIMARY KEY, hash TEXT, salt TEXT, token_enlace TEXT);
  CREATE TABLE IF NOT EXISTS cambios (n INTEGER PRIMARY KEY AUTOINCREMENT, coleccion TEXT NOT NULL, id TEXT NOT NULL, usuario TEXT);
  CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
  CREATE TABLE IF NOT EXISTS codigos (usuario TEXT PRIMARY KEY, hash TEXT NOT NULL, expira INTEGER NOT NULL, intentos INTEGER NOT NULL DEFAULT 0, enviado INTEGER NOT NULL);
`;
const j = (campo, alias) => `json_extract(datos, '$.${campo}') AS ${alias}`;
const VISTAS = {
  v_opp: `SELECT ${j("numero", "opp")}, ${j("marca", "marca")}, ${j("modelo", "modelo")}, ${j("color", "color")}, ${j("chasisLlegada", "chasis_llegada")}, ${j("chasisSalida", "chasis_salida")}, actualizado FROM documentos WHERE coleccion = 'opps'`,
  v_opp_items: `SELECT json_extract(d.datos, '$.numero') AS opp, i.key AS item, json_extract(i.value, '$.estado') AS estado_dea, json_extract(i.value, '$.entrega') AS fecha_entrega, json_extract(i.value, '$.recepcion') AS fecha_recepcion, json_extract(i.value, '$.responsable') AS responsable FROM documentos d, json_each(d.datos, '$.items') i WHERE d.coleccion = 'opps'`,
  v_observaciones: `SELECT id, ${j("opp", "opp")}, ${j("item", "item")}, ${j("responsable", "responsable")}, ${j("fechaObs", "fecha_observacion")}, ${j("fechaSub", "fecha_subsanacion")}, ${j("motivo", "motivo")}, ${j("m6", "categoria_6m")}, ${j("causa", "causa_raiz")}, ${j("accion", "accion_correctiva")}, ${j("pdca", "etapa_pdca")} FROM documentos WHERE coleccion = 'observaciones'`,
  v_personal: `SELECT ${j("nombre", "nombre")}, ${j("especialidad", "especialidad")}, ${j("pagaMargen", "se_le_firma")}, ${j("nota", "nota")} FROM documentos WHERE coleccion = 'personal'`,
  v_produccion: `SELECT id, ${j("tipo", "tipo")}, ${j("numero", "numero")}, ${j("cliente", "cliente")}, ${j("modelo", "modelo")}, ${j("chasis", "chasis")}, ${j("contrato", "fecha_contrato")}, ${j("leadTime", "lead_time")}, ${j("salida", "salida_planta")} FROM documentos WHERE coleccion = 'produccion'`,
  v_produccion_etapas: `SELECT d.id, json_extract(d.datos, '$.numero') AS numero, e.key AS etapa, json_extract(e.value, '$.resp') AS responsable, json_extract(e.value, '$.plan.inicio') AS plan_inicio, json_extract(e.value, '$.plan.fin') AS plan_fin, json_extract(e.value, '$.real.inicio') AS real_inicio, json_extract(e.value, '$.real.fin') AS real_fin FROM documentos d, json_each(d.datos, '$.etapas') e WHERE d.coleccion = 'produccion'`,
  v_fdv_piezas: `SELECT json_extract(d.datos, '$.numero') AS opp, json_extract(p.value, '$.sec') AS seccion, json_extract(p.value, '$.n') AS n, json_extract(p.value, '$.nombre') AS pieza, json_extract(p.value, '$.estado') AS estado, json_array_length(p.value, '$.problemas') AS fallas FROM documentos d, json_each(d.datos, '$.piezas') p WHERE d.coleccion = 'fdv'`,
  v_posventa: `SELECT ${j("op", "unidad")}, ${j("placa", "placa")}, ${j("cliente", "cliente")}, ${j("marca", "marca")}, ${j("modelo", "modelo")}, ${j("inicioGar", "inicio_garantia")}, ${j("finGar", "fin_garantia")}, ${j("finGarElec", "fin_garantia_electrica")}, json_array_length(datos, '$.reclamos') AS reclamos FROM documentos WHERE coleccion = 'posventa'`,
  v_posventa_reclamos: `SELECT json_extract(d.datos, '$.op') AS unidad, json_extract(r.value, '$.fecha') AS fecha, json_extract(r.value, '$.area') AS area, json_extract(r.value, '$.subcategoria') AS subcategoria, json_extract(r.value, '$.tecnico') AS tecnico, json_extract(r.value, '$.ejecucion') AS trabajo FROM documentos d, json_each(d.datos, '$.reclamos') r WHERE d.coleccion = 'posventa'`,
  v_auditorias: `SELECT id, ${j("fecha", "fecha")}, ${j("area", "area")}, ${j("quien", "persona")}, ${j("opp", "opp")}, ${j("tema", "tema")}, ${j("estado", "resultado")}, ${j("nego", "quien_se_nego")}, ${j("motivo", "motivo")}, ${j("hallazgos", "hallazgos")}, ${j("proxima", "volver_a_auditar")}, ${j("intento", "intento")} FROM documentos WHERE coleccion = 'auditorias'`,
  v_acuerdos: `SELECT id, ${j("fecha", "fecha")}, ${j("tema", "tema")}, ${j("descripcion", "acuerdo")}, ${j("responsable", "responsable")}, ${j("fechaCompromiso", "fecha_compromiso")}, ${j("estado", "estado")} FROM documentos WHERE coleccion = 'acuerdos'`,
  v_usuarios: `SELECT id, ${j("nombre", "nombre")}, ${j("correo", "correo")}, ${j("rol", "perfil")}, ${j("cargo", "cargo")}, ${j("estado", "estado")}, ${j("activo", "permitido")} FROM documentos WHERE coleccion = 'usuarios'`,
  v_tareas: `SELECT usuario, id, ${j("titulo", "tarea")}, ${j("vence", "vence")}, ${j("repetir", "se_repite")}, ${j("hecha", "hecha")}, ${j("hechaEn", "hecha_el")}, ${j("pospuesta", "veces_pospuesta")} FROM privados WHERE coleccion = 'mis_tareas'`,
};
const VISTAS_VER = crypto.createHash("sha1").update(JSON.stringify(VISTAS)).digest("hex").slice(0, 12);

const qPut = "INSERT INTO documentos (coleccion, id, datos, actualizado) VALUES (?, ?, ?, datetime('now','localtime')) ON CONFLICT (coleccion, id) DO UPDATE SET datos = excluded.datos, actualizado = excluded.actualizado";
const qPutPriv = "INSERT INTO privados (usuario, coleccion, id, datos, actualizado) VALUES (?, ?, ?, ?, datetime('now','localtime')) ON CONFLICT (usuario, coleccion, id) DO UPDATE SET datos = excluded.datos, actualizado = excluded.actualizado";
const qCred = "INSERT INTO credenciales (usuario, hash, salt, token_enlace, clave_temp) VALUES (?, ?, ?, ?, ?) ON CONFLICT (usuario) DO UPDATE SET hash = excluded.hash, salt = excluded.salt, token_enlace = excluded.token_enlace, clave_temp = excluded.clave_temp";
const credArgs = (id, d) => [id, d.hash || null, d.salt || null, d.invToken || null, d.claveTemp || null];
const qCambio = "INSERT INTO cambios (coleccion, id, usuario) VALUES (?, ?, ?)";
// Las contraseñas (cifradas) y los códigos de enlace van en la tabla "credenciales", nunca junto a los datos.
// claveTemp: la contraseña que el administrador asignó, visible solo para administradores hasta que la persona ponga la suya.
const SECRETOS = ["hash", "salt", "invToken", "claveTemp"];
const sinSecretos = u => { const r = { ...u }; SECRETOS.forEach(k => delete r[k]); return r; };

/* ---------- arranque (una vez por servidor) ---------- */
let inicio = null;
const iniciar = () => inicio ||= (async () => {
  if (errorConfig) throw errorConfig;
  await store.script(ESQUEMA);
  // Columna nueva (versión 3.1): contraseña temporal asignada por el administrador.
  if (!(await store.all("SELECT name FROM pragma_table_info('credenciales')")).some(c => c.name === "clave_temp"))
    await store.run("ALTER TABLE credenciales ADD COLUMN clave_temp TEXT");
  const ver = await store.get("SELECT v FROM meta WHERE k = 'vistas'");
  if (ver?.v !== VISTAS_VER) {
    await store.script(Object.entries(VISTAS).map(([n, q]) => `DROP VIEW IF EXISTS ${n}; CREATE VIEW ${n} AS ${q};`).join("\n"));
    await store.run("INSERT INTO meta (k, v) VALUES ('vistas', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", [VISTAS_VER]);
  }
  // Primera vez en esta PC: pasa los datos iniciales (data/db.json) a la base SQL.
  if (!EN_NUBE && !(await store.get("SELECT COUNT(*) AS n FROM documentos")).n && fs.existsSync(SEED_FILE)) {
    const seed = JSON.parse(fs.readFileSync(SEED_FILE, "utf8")); const stmts = [];
    COLS.forEach(c => Object.entries(seed[c] || {}).forEach(([id, d]) => stmts.push([qPut, [c, id, JSON.stringify(d)]])));
    await store.batch(stmts);
    console.log(`\nBase de datos SQL creada con ${stmts.length} registros de ${path.basename(SEED_FILE)}.`);
  }
  // Datos antiguos: si algún usuario aún trae la contraseña dentro, se pasa a "credenciales".
  const viejos = (await store.all("SELECT id, datos FROM documentos WHERE coleccion = 'usuarios'")).map(r => [r.id, JSON.parse(r.datos)]).filter(([, u]) => SECRETOS.some(k => k in u));
  if (viejos.length) await store.batch(viejos.flatMap(([id, u]) => [[qCred, credArgs(id, u)], [qPut, ["usuarios", id, JSON.stringify(sinSecretos(u))]]]));
  // Si .env trae ADMIN_EMAIL y ADMIN_PASSWORD y aún no hay administrador, se crea.
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    const us = await usuarios();
    if (!hayAdmin(us)) {
      const c = process.env.ADMIN_EMAIL.trim().toLowerCase(), id = idDeCorreo(c, us);
      await guardar("usuarios", id, { usuario: c, correo: c, nombre: "Administrador", rol: "Administrador", cargo: "", permisos: allPerms("editar"), activo: true, estado: "activo", ...hashClave(process.env.ADMIN_PASSWORD) });
      console.log(`\nSe creó el administrador ${c} con la contraseña de ADMIN_PASSWORD.\n`);
    }
  }
  backupLocal();
})().catch(e => { inicio = null; throw e; });

// En esta PC: una copia de la base por día. En la nube, Turso guarda su propio historial.
let backupDay = "";
function backupLocal() {
  if (EN_NUBE) return;
  const day = new Date().toISOString().slice(0, 10);
  if (day === backupDay) return;
  backupDay = day;
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const f = path.join(BACKUP_DIR, `intramet-${day}.db`);
    if (!fs.existsSync(f)) store.raw.exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`);
  } catch (e) { console.error("No se pudo hacer el respaldo diario:", e.message); }
}

/* ---------- lectura y escritura ---------- */
async function getDoc(col, id) {
  const r = await store.get("SELECT datos FROM documentos WHERE coleccion = ? AND id = ?", [col, id]);
  return r ? JSON.parse(r.datos) : undefined;
}
const conCred = r => { const u = JSON.parse(r.datos); if (r.hash) { u.hash = r.hash; u.salt = r.salt; } if (r.token_enlace) u.invToken = r.token_enlace; if (r.clave_temp) u.claveTemp = r.clave_temp; return u; };
const SEL_USU = "SELECT d.id, d.datos, c.hash, c.salt, c.token_enlace, c.clave_temp FROM documentos d LEFT JOIN credenciales c ON c.usuario = d.id WHERE d.coleccion = 'usuarios'";
// Cuando la persona pone su propia contraseña, la temporal deja de existir.
const conClavePropia = (u, clave) => { const r = { ...u, ...hashClave(String(clave)) }; delete r.claveTemp; delete r.cambiarClave; delete r.recupera; return r; };
// Contraseña temporal fácil de dictar: sin letras que se confunden (l, 1, o, 0).
const claveTemporal = () => { const abc = "abcdefghjkmnpqrstuvwxyz23456789"; return "Intramet-" + Array.from(crypto.randomBytes(6), b => abc[b % abc.length]).join(""); };
async function usuarios() { const m = {}; (await store.all(SEL_USU)).forEach(r => { m[r.id] = conCred(r); }); return m; }
async function usuario(id) { const r = await store.get(SEL_USU + " AND d.id = ?", [id]); return r ? conCred(r) : undefined; }

// Guarda (o borra, si d es undefined) un registro y anota el cambio para las demás pantallas.
let escrituras = 0;
async function guardar(col, id, d) {
  const stmts = [];
  if (d === undefined) {
    stmts.push(["DELETE FROM documentos WHERE coleccion = ? AND id = ?", [col, id]]);
    if (col === "usuarios") stmts.push(["DELETE FROM credenciales WHERE usuario = ?", [id]], ["DELETE FROM sesiones WHERE usuario = ?", [id]], ["DELETE FROM privados WHERE usuario = ?", [id]]);
  } else if (col !== "usuarios") stmts.push([qPut, [col, id, JSON.stringify(d)]]);
  else stmts.push([qPut, [col, id, JSON.stringify(sinSecretos(d))]], [qCred, credArgs(id, d)]);
  stmts.push([qCambio, [col, id, null]]);
  if (++escrituras % 50 === 0) stmts.push(["DELETE FROM cambios WHERE n < (SELECT MAX(n) FROM cambios) - 2000", []]);
  await store.batch(stmts);
  backupLocal();
}
const versionActual = async () => Number((await store.get("SELECT COALESCE(MAX(n), 0) AS v FROM cambios")).v) || 0;

/* ---------- usuarios y sesiones ---------- */
function hashClave(clave, salt = crypto.randomBytes(16).toString("hex")) {
  return { salt, hash: crypto.scryptSync(clave, salt, 64).toString("hex") };
}
function claveOk(u, clave) {
  if (!u?.hash || !u?.salt) return false;
  const a = Buffer.from(crypto.scryptSync(String(clave), u.salt, 64).toString("hex")), b = Buffer.from(u.hash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// Lo que se envía al navegador: nunca el hash, la sal ni el código del enlace personal.
// El DNI y el celular solo los reciben los administradores.
const publico = (u, admin = true) => { if (!u) return null; const r = sinSecretos(u); if (!admin) { delete r.dni; delete r.telefono; } return r; };
const CORREO_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const nuevoToken = () => crypto.randomBytes(18).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24).padEnd(24, "x");
const permisosDe = u => ({ ...allPerms("ver"), ...(u.permisos || {}) });
const esAdmin = u => permisosDe(u).usuarios === "editar";
const hayAdmin = us => Object.values(us).some(u => u.hash && esAdmin(u) && u.activo !== false);
const idDeCorreo = (c, us) => { let id = c.split("@")[0].replace(/[^a-z0-9_-]/g, "-").slice(0, 40) || "usuario"; for (let i = 2; us[id]; i++) id = id.replace(/-\d+$/, "") + "-" + i; return id; };
const correoUsado = (us, correo, salvo) => Object.entries(us).some(([k, x]) => k !== salvo && (x.correo === correo || x.usuario === correo));

const cookies = req => Object.fromEntries((req.headers.cookie || "").split(";").map(c => c.trim().split("=")).filter(p => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join("="))]));
async function sessionUser(req) {
  const sid = cookies(req).sid;
  if (!sid || !/^[a-f0-9]{64}$/.test(sid)) return null;
  const r = await store.get("SELECT s.usuario, s.expira, d.datos, c.hash, c.salt FROM sesiones s JOIN documentos d ON d.coleccion = 'usuarios' AND d.id = s.usuario LEFT JOIN credenciales c ON c.usuario = s.usuario WHERE s.sid = ?", [sid]);
  if (!r || Number(r.expira) < Date.now()) return null;
  const u = conCred(r);
  if (u.activo === false) return null;
  return { id: r.usuario, ...u };
}
const sessionInfo = u => ({ id: u.id, usuario: u.usuario, nombre: u.nombre, correo: u.correo || "", rol: u.rol, cargo: u.cargo || "", permisos: permisosDe(u), debeCambiar: !!u.cambiarClave });
const cookieSesion = (req, valor, maxAge) => `sid=${valor}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${req.secure ? "; Secure" : ""}`;
async function abrirSesion(req, res, uid) {
  const sid = crypto.randomBytes(32).toString("hex");
  await store.batch([["DELETE FROM sesiones WHERE expira < ?", [Date.now()]], ["INSERT INTO sesiones (sid, usuario, expira) VALUES (?, ?, ?)", [sid, uid, Date.now() + SESSION_DAYS * 864e5]]]);
  res.set("Set-Cookie", cookieSesion(req, sid, SESSION_DAYS * 86400));
}
const cerrarSesionesDe = uid => store.run("DELETE FROM sesiones WHERE usuario = ?", [uid]);

/* ---------- app ---------- */
const app = express();
app.set("trust proxy", true);
app.use(express.json({ limit: "5mb" }));
app.use(express.static(path.join(__dirname, "public")));
// Los manejadores asíncronos pasan sus errores al manejador de errores del final.
const h = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
app.use("/api", h(async (req, res, next) => { await iniciar(); next(); }));

const intentos = new Map();
// Limita los intentos fallidos por IP (contraseñas y enlaces personales).
function limite(req, res) {
  const ip = req.ip, n = intentos.get(ip) || { c: 0, t: Date.now() };
  if (Date.now() - n.t > 15 * 60e3) { n.c = 0; n.t = Date.now(); }
  intentos.set(ip, n);
  if (n.c >= 10) { res.status(429).json({ message: "Demasiados intentos. Espera 15 minutos." }); return null; }
  return n;
}
app.post("/api/login", h(async (req, res) => {
  const n = limite(req, res); if (!n) return;
  const login = String(req.body?.usuario || "").trim().toLowerCase(), us = await usuarios();
  const entry = login && Object.entries(us).find(([, u]) => u.usuario === login || (u.correo && u.correo === login));
  if (entry && entry[1].estado === "pendiente" && !entry[1].hash) return res.status(401).json({ message: "Aún no activas tu cuenta. Abre el enlace personal que te envió el administrador." });
  if (!entry || !claveOk(entry[1], req.body?.clave)) { n.c++; return res.status(401).json({ message: "Correo o contraseña incorrectos." }); }
  if (entry[1].estado === "solicitud") return res.status(403).json({ message: "Tu solicitud de acceso aún no ha sido aprobada. Te avisarán cuando el administrador la apruebe." });
  if (entry[1].activo === false) return res.status(403).json({ message: "Tu usuario está bloqueado. Habla con el administrador." });
  intentos.delete(req.ip);
  await abrirSesion(req, res, entry[0]);
  res.json(sessionInfo({ id: entry[0], ...entry[1] }));
}));

// Estado inicial: si aún no hay administrador, la página muestra "Crear cuenta de administrador".
app.get("/api/inicio", h(async (req, res) => res.json({ configurar: !hayAdmin(await usuarios()), correo: correo.activo })));

/* ---------- ¿Olvidaste tu contraseña? Código por correo ----------
   1) La persona escribe su correo y recibe un código de 6 números (vale 15 minutos, 5 intentos).
   2) Escribe el código y su nueva contraseña, y entra. El código se guarda cifrado y sirve una sola vez. */
const MIN_CODIGO = 15;
const buscarPorCorreo = (us, c) => Object.entries(us).find(([, u]) => u.correo === c || u.usuario === c);
app.post("/api/clave/codigo", h(async (req, res) => {
  const n = limite(req, res); if (!n) return;
  if (!correo.activo) return res.status(503).json({ code: "sin_correo", message: "El envío de códigos por correo aún no está configurado. Pide ayuda al administrador." });
  const c = String(req.body?.correo || "").trim().toLowerCase();
  if (!CORREO_RE.test(c)) return res.status(400).json({ message: "Escribe tu correo." });
  n.c++;
  const e = buscarPorCorreo(await usuarios(), c);
  // Siempre se responde igual, exista o no el correo, para no revelar quién está registrado.
  if (e && e[1].activo !== false && e[1].estado !== "solicitud") {
    const [id, u] = e;
    const prev = await store.get("SELECT enviado FROM codigos WHERE usuario = ?", [id]);
    if (prev && Date.now() - Number(prev.enviado) < 60e3) return res.status(429).json({ message: "Ya te enviamos un código hace menos de un minuto. Revisa tu correo (también la carpeta Spam o Correo no deseado)." });
    const codigo = String(crypto.randomInt(0, 1e6)).padStart(6, "0"), salt = crypto.randomBytes(16).toString("hex");
    await store.run("INSERT INTO codigos (usuario, hash, expira, intentos, enviado) VALUES (?, ?, ?, 0, ?) ON CONFLICT (usuario) DO UPDATE SET hash = excluded.hash, expira = excluded.expira, intentos = 0, enviado = excluded.enviado",
      [id, salt + ":" + crypto.scryptSync(codigo, salt, 32).toString("hex"), Date.now() + MIN_CODIGO * 60e3, Date.now()]);
    try { await correo.enviar({ para: u.correo || u.usuario, ...correoCodigo(u.nombre || "", codigo, MIN_CODIGO) }); }
    catch (err) { console.error("No se pudo enviar el correo:", err.message); return res.status(502).json({ message: "No se pudo enviar el correo en este momento. Intenta de nuevo en unos minutos o pide ayuda al administrador." }); }
  }
  res.json({ ok: true, minutos: MIN_CODIGO });
}));
app.post("/api/clave/cambiar", h(async (req, res) => {
  const n = limite(req, res); if (!n) return;
  const c = String(req.body?.correo || "").trim().toLowerCase(), cod = String(req.body?.codigo || "").replace(/\D/g, ""), nueva = String(req.body?.nueva || "");
  if (nueva.length < 6) return res.status(400).json({ message: "La nueva contraseña debe tener al menos 6 caracteres." });
  const malo = msg => { n.c++; return res.status(400).json({ message: msg }); };
  const e = buscarPorCorreo(await usuarios(), c);
  const r = e && await store.get("SELECT hash, expira, intentos FROM codigos WHERE usuario = ?", [e[0]]);
  if (!r || e[1].activo === false) return malo("El código no es correcto o ya venció. Pide uno nuevo.");
  const [id, u] = e;
  if (Number(r.expira) < Date.now() || Number(r.intentos) >= 5) { await store.run("DELETE FROM codigos WHERE usuario = ?", [id]); return malo("El código venció o se intentó demasiadas veces. Pide uno nuevo."); }
  const [salt, hash] = String(r.hash).split(":");
  const valido = cod.length === 6 && crypto.timingSafeEqual(Buffer.from(crypto.scryptSync(cod, salt, 32).toString("hex")), Buffer.from(hash));
  if (!valido) {
    await store.run("UPDATE codigos SET intentos = intentos + 1 WHERE usuario = ?", [id]);
    const quedan = 4 - Number(r.intentos);
    return malo(quedan > 0 ? `El código no es correcto. Te quedan ${quedan} intento(s).` : "El código no es correcto. Pide uno nuevo.");
  }
  await store.run("DELETE FROM codigos WHERE usuario = ?", [id]);
  const nuevo = conClavePropia({ ...u, estado: u.estado === "pendiente" ? "activo" : u.estado }, nueva);
  delete nuevo.invToken;
  await cerrarSesionesDe(id);
  await guardar("usuarios", id, nuevo);
  intentos.delete(req.ip);
  await abrirSesion(req, res, id);
  res.json({ ok: true });
}));
app.post("/api/configurar", h(async (req, res) => {
  const n = limite(req, res); if (!n) return;
  const us = await usuarios();
  if (hayAdmin(us)) return res.status(403).json({ message: "El administrador ya fue creado. Inicia sesión." });
  const { nombre, correo, clave } = req.body || {}, c = String(correo || "").trim().toLowerCase();
  if (!String(nombre || "").trim()) return res.status(400).json({ message: "Escribe tu nombre." });
  if (!CORREO_RE.test(c)) return res.status(400).json({ message: "Escribe un correo válido." });
  if (String(clave || "").length < 8) return res.status(400).json({ message: "La contraseña del administrador debe tener al menos 8 caracteres." });
  const prev = Object.entries(us).find(([, u]) => u.correo === c || u.usuario === c);
  const id = prev ? prev[0] : idDeCorreo(c, us);
  const u = conClavePropia({ ...(prev ? prev[1] : {}), usuario: c, correo: c, nombre: String(nombre).trim(), rol: "Administrador", cargo: prev?.[1].cargo || "", permisos: allPerms("editar"), activo: true, estado: "activo" }, clave);
  delete u.invToken;
  await guardar("usuarios", id, u);
  await abrirSesion(req, res, id);
  res.json(sessionInfo({ id, ...u }));
}));

// Solicitar acceso: la persona se registra con su correo y contraseña; entra cuando un administrador la aprueba.
app.post("/api/solicitar", h(async (req, res) => {
  const n = limite(req, res); if (!n) return;
  const { nombre, correo, clave, cargo, dni, telefono } = req.body || {}, c = String(correo || "").trim().toLowerCase();
  if (!String(nombre || "").trim()) return res.status(400).json({ message: "Escribe tu nombre y apellido." });
  if (!CORREO_RE.test(c)) return res.status(400).json({ message: "Escribe un correo válido." });
  if (String(clave || "").length < 6) return res.status(400).json({ message: "La contraseña debe tener al menos 6 caracteres." });
  n.c++;
  const us = await usuarios();
  if (correoUsado(us, c)) return res.status(400).json({ message: "Ese correo ya está registrado. Inicia sesión o pide al administrador un enlace nuevo." });
  if (Object.values(us).filter(u => u.estado === "solicitud").length >= 50) return res.status(429).json({ message: "Hay demasiadas solicitudes pendientes. Pide al administrador que las revise." });
  const id = idDeCorreo(c, us);
  await guardar("usuarios", id, { usuario: c, correo: c, nombre: String(nombre).trim().slice(0, 80), cargo: String(cargo || "").trim().slice(0, 80), dni: String(dni || "").trim().slice(0, 12), telefono: String(telefono || "").trim().slice(0, 20),
    rol: "Técnico (solo ver)", permisos: allPerms("ver"), activo: true, estado: "solicitud", creado: new Date().toISOString().slice(0, 10), ...hashClave(String(clave)) });
  res.status(201).json({ ok: true });
}));

// Enlace personal: muestra a quién pertenece y permite crear la contraseña. Al usarse, deja de valer.
async function porToken(t) {
  if (!/^[a-z0-9]{20,40}$/.test(t || "")) return null;
  const r = await store.get("SELECT usuario FROM credenciales WHERE token_enlace = ?", [t]);
  if (!r) return null;
  const u = await usuario(r.usuario);
  return u ? [r.usuario, u] : null;
}
app.get("/api/invitacion/:token", h(async (req, res) => {
  const n = limite(req, res); if (!n) return;
  const e = await porToken(req.params.token);
  if (!e) { n.c++; return res.status(404).json({ message: "Este enlace ya no es válido. Pide uno nuevo al administrador." }); }
  if (e[1].activo === false) return res.status(403).json({ message: "Tu acceso está bloqueado. Habla con el administrador." });
  res.json({ nombre: e[1].nombre, correo: e[1].correo || e[1].usuario, rol: e[1].rol, cargo: e[1].cargo || "" });
}));
app.post("/api/invitacion/:token", h(async (req, res) => {
  const n = limite(req, res); if (!n) return;
  const e = await porToken(req.params.token);
  if (!e) { n.c++; return res.status(404).json({ message: "Este enlace ya no es válido. Pide uno nuevo al administrador." }); }
  if (e[1].activo === false) return res.status(403).json({ message: "Tu acceso está bloqueado. Habla con el administrador." });
  if (String(req.body?.clave || "").length < 6) return res.status(400).json({ message: "La contraseña debe tener al menos 6 caracteres." });
  const [id, prev] = e;
  const u = conClavePropia({ ...prev, estado: "activo", activado: new Date().toISOString() }, req.body.clave);
  delete u.invToken;
  intentos.delete(req.ip);
  await cerrarSesionesDe(id);
  await guardar("usuarios", id, u);
  await abrirSesion(req, res, id);
  res.json(sessionInfo({ id, ...u }));
}));

// "¿Olvidaste tu contraseña?": la persona deja su correo y el administrador ve el pedido en la pestaña Usuarios.
// Siempre responde lo mismo, para no revelar qué correos están registrados.
app.post("/api/olvide", h(async (req, res) => {
  const n = limite(req, res); if (!n) return;
  n.c++;
  const c = String(req.body?.correo || "").trim().toLowerCase();
  if (!CORREO_RE.test(c)) return res.status(400).json({ message: "Escribe tu correo." });
  const e = Object.entries(await usuarios()).find(([, u]) => u.correo === c || u.usuario === c);
  if (e && e[1].activo !== false && e[1].estado !== "solicitud") await guardar("usuarios", e[0], { ...e[1], recupera: new Date().toISOString() });
  res.json({ ok: true });
}));

// Código de recuperación del administrador: si olvida su contraseña, entra con su correo y este código.
// Se guarda cifrado y sirve una sola vez.
const leerCodigo = async () => { const r = await store.get("SELECT v FROM meta WHERE k = 'codigo_admin'"); try { return r ? JSON.parse(r.v) : null; } catch (e) { return null; } };
app.post("/api/recuperar-admin", h(async (req, res) => {
  const n = limite(req, res); if (!n) return;
  const { correo, codigo, nueva } = req.body || {}, c = String(correo || "").trim().toLowerCase();
  const cod = String(codigo || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (String(nueva || "").length < 8) return res.status(400).json({ message: "La nueva contraseña debe tener al menos 8 caracteres." });
  const guardado = await leerCodigo(), us = await usuarios();
  const e = Object.entries(us).find(([, u]) => u.correo === c || u.usuario === c);
  const valido = guardado && cod.length >= 12 && e && esAdmin(e[1]) && e[1].activo !== false &&
    crypto.timingSafeEqual(Buffer.from(crypto.scryptSync(cod, guardado.salt, 64).toString("hex")), Buffer.from(guardado.hash));
  if (!valido) { n.c++; return res.status(400).json({ message: "El correo o el código de recuperación no son correctos." }); }
  const [id, u] = e;
  await store.run("DELETE FROM meta WHERE k = 'codigo_admin'");
  await cerrarSesionesDe(id);
  await guardar("usuarios", id, conClavePropia(u, nueva));
  intentos.delete(req.ip);
  await abrirSesion(req, res, id);
  res.json({ ok: true });
}));

app.post("/api/logout", h(async (req, res) => {
  const sid = cookies(req).sid;
  if (sid) await store.run("DELETE FROM sesiones WHERE sid = ?", [sid]);
  res.set("Set-Cookie", cookieSesion(req, "", 0));
  res.status(204).end();
}));

// Todo lo demás en /api necesita sesión.
app.use("/api", h(async (req, res, next) => {
  const u = await sessionUser(req);
  if (!u) return res.status(401).json({ message: "Inicia sesión." });
  req.user = u;
  next();
}));

app.get("/api/sesion", (req, res) => res.json(sessionInfo(req.user)));

// Cambiar el propio correo de acceso (pide la contraseña actual).
app.post("/api/mi-correo", h(async (req, res) => {
  const { correo, clave } = req.body || {}, c = String(correo || "").trim().toLowerCase();
  if (!claveOk(req.user, clave)) return res.status(400).json({ message: "La contraseña no es correcta." });
  if (!CORREO_RE.test(c)) return res.status(400).json({ message: "Escribe un correo válido." });
  if (correoUsado(await usuarios(), c, req.user.id)) return res.status(400).json({ message: "Ese correo ya lo usa otra persona." });
  const u = await usuario(req.user.id); u.correo = c; u.usuario = c;
  await guardar("usuarios", req.user.id, u);
  res.json({ correo: c });
}));

// Direcciones con las que otros equipos pueden entrar a esta página.
app.get("/api/red", (req, res) => {
  const nets = EN_NUBE ? [] : Object.entries(require("os").networkInterfaces()).flatMap(([nombre, xs]) => (xs || []).filter(x => x.family === "IPv4" && !x.internal).map(x => ({ nombre, ip: x.address })));
  const publica = process.env.PUBLIC_URL || (EN_NUBE ? `${req.protocol}://${req.get("host")}` : "");
  res.json({ puerto: PORT, nube: EN_NUBE, direcciones: nets.map(x => ({ ...x, url: `http://${x.ip}:${PORT}`, tipo: x.ip.startsWith("100.") ? "tailscale" : /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x.ip) ? "red local" : "pública" })), publica });
});

// Cambiar la propia contraseña. Si entró con una contraseña temporal del administrador, no hace falta la actual.
app.post("/api/mi-clave", h(async (req, res) => {
  const { actual, nueva } = req.body || {};
  if (!req.user.cambiarClave && !claveOk(req.user, actual)) return res.status(400).json({ message: "La contraseña actual no es correcta." });
  if (String(nueva || "").length < 6) return res.status(400).json({ message: "La nueva contraseña debe tener al menos 6 caracteres." });
  const u = await usuario(req.user.id);
  if (u.claveTemp && String(nueva) === u.claveTemp) return res.status(400).json({ message: "Elige una contraseña distinta a la que te dio el administrador." });
  await guardar("usuarios", req.user.id, conClavePropia(u, nueva));
  res.status(204).end();
}));

const soloAdmin = (req, res, next) => esAdmin(req.user) ? next() : res.status(403).json({ message: "Solo un administrador puede hacer esto." });

// Registra a una persona con sus datos. Si no se da contraseña, queda pendiente hasta que abra su enlace personal.
app.post("/api/usuarios", soloAdmin, h(async (req, res) => {
  const { nombre, correo, dni, telefono, clave, rol, cargo, permisos } = req.body || {};
  const c = String(correo || "").trim().toLowerCase(), us = await usuarios();
  if (!CORREO_RE.test(c)) return res.status(400).json({ message: "Escribe un correo válido." });
  if (correoUsado(us, c)) return res.status(400).json({ message: "Ese correo ya está registrado." });
  if (!String(nombre || "").trim()) return res.status(400).json({ message: "Escribe el nombre." });
  if (clave && String(clave).length < 6) return res.status(400).json({ message: "La contraseña debe tener al menos 6 caracteres." });
  const id = idDeCorreo(c, us), token = clave ? null : nuevoToken();
  await guardar("usuarios", id, { usuario: c, correo: c, nombre: String(nombre).trim(), dni: String(dni || "").trim(), telefono: String(telefono || "").trim(),
    rol: String(rol || ""), cargo: String(cargo || ""), permisos: { ...allPerms("ver"), ...(isObj(permisos) ? permisos : {}) }, activo: true, creado: new Date().toISOString().slice(0, 10),
    ...(clave ? { estado: "activo", ...hashClave(String(clave)), claveTemp: String(clave), cambiarClave: true } : { estado: "pendiente", invToken: token }) });
  res.status(201).json({ id, token });
}));

// Devuelve el enlace personal de una persona; con {nuevo:true} lo cambia y el anterior deja de valer.
app.post("/api/usuarios/:id/enlace", soloAdmin, h(async (req, res) => {
  const u = await usuario(req.params.id);
  if (!u) return res.status(404).json({ message: "No existe ese usuario." });
  if (req.params.id === req.user.id) return res.status(400).json({ message: "Tu propio enlace no es necesario: ya tienes sesión." });
  if (!u.invToken || req.body?.nuevo) { u.invToken = nuevoToken(); await guardar("usuarios", req.params.id, u); }
  res.json({ token: u.invToken });
}));

// El administrador da una contraseña nueva a una persona (la escribe o se genera sola) y la puede ver
// hasta que esa persona la cambie por una propia. Cierra las sesiones abiertas de esa persona.
app.post("/api/usuarios/:id/clave", soloAdmin, h(async (req, res) => {
  const u = await usuario(req.params.id);
  if (!u) return res.status(404).json({ message: "No existe ese usuario." });
  if (req.params.id === req.user.id) return res.status(400).json({ message: "Para tu propia contraseña usa “Cambiar mi contraseña” en tu menú." });
  const clave = req.body?.clave ? String(req.body.clave) : claveTemporal();
  if (clave.length < 6) return res.status(400).json({ message: "La contraseña debe tener al menos 6 caracteres." });
  const nuevo = { ...u, ...hashClave(clave), claveTemp: clave, cambiarClave: true, estado: u.estado === "pendiente" ? "activo" : u.estado };
  delete nuevo.recupera; delete nuevo.invToken;
  await cerrarSesionesDe(req.params.id);
  await guardar("usuarios", req.params.id, nuevo);
  res.json({ clave });
}));

// Contraseñas temporales que el administrador asignó y la persona aún no cambió (solo administradores).
app.get("/api/usuarios-claves", soloAdmin, h(async (req, res) => {
  const filas = await store.all("SELECT usuario, clave_temp FROM credenciales WHERE clave_temp IS NOT NULL");
  res.set("Cache-Control", "no-store").json(Object.fromEntries(filas.map(r => [r.usuario, r.clave_temp])));
}));

// Código de recuperación del administrador: ver si existe y generar uno nuevo (se muestra una sola vez).
app.get("/api/codigo-recuperacion", soloAdmin, h(async (req, res) => {
  const g = await leerCodigo();
  res.json({ existe: !!g, fecha: g?.fecha || null });
}));
app.post("/api/codigo-recuperacion", soloAdmin, h(async (req, res) => {
  const abc = "ABCDEFGHJKMNPQRSTUVWXYZ23456789", raw = Array.from(crypto.randomBytes(12), b => abc[b % abc.length]).join("");
  const salt = crypto.randomBytes(16).toString("hex"), hash = crypto.scryptSync(raw, salt, 64).toString("hex");
  await store.run("INSERT INTO meta (k, v) VALUES ('codigo_admin', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", [JSON.stringify({ salt, hash, fecha: new Date().toISOString().slice(0, 10), por: req.user.id })]);
  res.json({ codigo: raw.match(/.{4}/g).join("-") });
}));

/* ---------- datos para la página ----------
   /api/datos entrega todo al abrir la página; /api/cambios devuelve solo lo que cambió desde entonces.
   La página pregunta cada pocos segundos (y al volver a la pestaña), así funciona también en la nube. */
const INTERVALO = EN_NUBE ? 15000 : 3000;
const preparar = (col, d, admin) => col === "usuarios" ? publico(d, admin) : d;
// Áreas que ya no se muestran en la página (Posventa tiene teléfonos de clientes): solo las recibe el administrador.
const SOLO_ADMIN_COLS = new Set(["posventa", "fdv", "produccion", "acuerdos"]);
app.get("/api/datos", h(async (req, res) => {
  const admin = esAdmin(req.user);
  const [v, docs, privs] = await Promise.all([versionActual(), store.all("SELECT coleccion, id, datos FROM documentos"), store.all("SELECT coleccion, id, datos FROM privados WHERE usuario = ?", [req.user.id])]);
  const datos = Object.fromEntries([...COLS, ...PRIV].map(c => [c, {}]));
  docs.forEach(r => { if (datos[r.coleccion] && (admin || !SOLO_ADMIN_COLS.has(r.coleccion))) datos[r.coleccion][r.id] = preparar(r.coleccion, JSON.parse(r.datos), admin); });
  privs.forEach(r => { if (datos[r.coleccion]) datos[r.coleccion][r.id] = JSON.parse(r.datos); });
  res.set("Cache-Control", "no-store").json({ v, datos, intervalo: INTERVALO });
}));
app.get("/api/cambios", h(async (req, res) => {
  res.set("Cache-Control", "no-store");
  const desde = Math.max(0, Number(req.query.desde) || 0), v = await versionActual();
  if (v === desde) return res.json({ v, cambios: [] });
  if (v < desde || v - desde > 500) return res.json({ v, recargar: true });
  const lista = await store.all("SELECT DISTINCT coleccion, id, usuario FROM cambios WHERE n > ? AND n <= ? AND (usuario IS NULL OR usuario = ?)", [desde, v, req.user.id]);
  const admin = esAdmin(req.user), comp = lista.filter(x => !x.usuario && (admin || !SOLO_ADMIN_COLS.has(x.coleccion))), prv = lista.filter(x => x.usuario);
  const leer = async (tabla, xs, extra = "", args = []) => {
    if (!xs.length) return new Map();
    const rows = await store.all(`SELECT coleccion, id, datos FROM ${tabla} WHERE ${extra}(coleccion || '/' || id) IN (${xs.map(() => "?").join(",")})`, [...args, ...xs.map(x => x.coleccion + "/" + x.id)]);
    return new Map(rows.map(r => [r.coleccion + "/" + r.id, JSON.parse(r.datos)]));
  };
  const [mc, mp] = await Promise.all([leer("documentos", comp), leer("privados", prv, "usuario = ? AND ", [req.user.id])]);
  const cambios = [
    ...comp.map(x => { const d = mc.get(x.coleccion + "/" + x.id); return { col: x.coleccion, id: x.id, data: d === undefined ? null : preparar(x.coleccion, d, admin) }; }),
    ...prv.map(x => ({ col: x.coleccion, id: x.id, data: mp.get(x.coleccion + "/" + x.id) ?? null })),
  ];
  res.json({ v, cambios });
}));

const isObj = v => v && typeof v === "object" && !Array.isArray(v);
// Revisa colección, identificador y que el usuario pueda editar esa área.
const checkWrite = h(async (req, res, next) => {
  const { col, id } = req.params;
  if (id && !ID_RE.test(id)) return res.status(400).json({ message: "Identificador no válido." });
  if (PRIV.includes(col)) return req.method !== "DELETE" && !isObj(req.body) ? res.status(400).json({ message: "Se esperaba un objeto." }) : privWrite(req, res);
  if (!COLS.includes(col)) return res.status(400).json({ message: "Colección no válida." });
  const mod = docMod(col, id);
  if (permisosDe(req.user)[mod] !== "editar") return res.status(403).json({ message: `Tu usuario solo puede ver esta área (${mod}).` });
  if (req.method !== "DELETE" && !isObj(req.body)) return res.status(400).json({ message: "Se esperaba un objeto." });
  next();
});
// Tareas y revisión semanal: cada usuario escribe solo las suyas.
async function privWrite(req, res) {
  const { col } = req.params, uid = req.user.id, m = req.method;
  const id = m === "POST" ? crypto.randomBytes(10).toString("hex") : req.params.id;
  const fila = m === "POST" ? null : await store.get("SELECT datos FROM privados WHERE usuario = ? AND coleccion = ? AND id = ?", [uid, col, id]);
  const cur = fila ? JSON.parse(fila.datos) : undefined;
  if (m === "PATCH" && !cur) return res.status(404).json({ message: "No existe." });
  const stmts = [];
  if (m === "DELETE") stmts.push(["DELETE FROM privados WHERE usuario = ? AND coleccion = ? AND id = ?", [uid, col, id]]);
  else {
    if (!cur && Number((await store.get("SELECT COUNT(*) AS n FROM privados WHERE usuario = ? AND coleccion = ?", [uid, col])).n) >= 2000) return res.status(400).json({ message: "Llegaste al máximo de registros. Elimina tareas hechas." });
    stmts.push([qPutPriv, [uid, col, id, JSON.stringify(m === "PATCH" ? { ...cur, ...req.body } : req.body)]]);
  }
  stmts.push([qCambio, [col, id, uid]]);
  await store.batch(stmts);
  return m === "DELETE" ? res.status(204).end() : res.status(m === "POST" ? 201 : 200).json({ id });
}
// Cambios a usuarios: nunca tocan la contraseña ni el nombre de usuario, y nadie se quita a sí mismo el acceso de administrador.
async function mergeUsuario(req, res, data) {
  const { id } = req.params, us = await usuarios(), cur = us[id];
  if (!cur) { res.status(400).json({ message: "Crea los usuarios desde la pestaña Usuarios." }); return null; }
  const correo = data.correo === undefined ? cur.correo : String(data.correo || "").trim().toLowerCase();
  if (correo !== cur.correo && (!CORREO_RE.test(correo) || correoUsado(us, correo, id))) { res.status(400).json({ message: "Ese correo no es válido o ya está registrado." }); return null; }
  const next = { ...cur, nombre: String(data.nombre ?? cur.nombre), rol: String(data.rol ?? cur.rol), cargo: String(data.cargo ?? cur.cargo ?? ""),
    correo, usuario: cur.correo && cur.usuario === cur.correo ? correo : cur.usuario, dni: String(data.dni ?? cur.dni ?? "").trim(), telefono: String(data.telefono ?? cur.telefono ?? "").trim(),
    permisos: { ...allPerms("ver"), ...(isObj(data.permisos) ? data.permisos : cur.permisos) }, activo: data.activo !== false,
    estado: cur.estado === "solicitud" && data.estado === "activo" ? "activo" : cur.estado };
  // El administrador puede descartar un pedido de "¿Olvidaste tu contraseña?" (recupera: null).
  if ("recupera" in data && !data.recupera) delete next.recupera;
  if (id === req.user.id && (next.permisos.usuarios !== "editar" || !next.activo)) { res.status(400).json({ message: "No puedes quitarte tu propio acceso de administrador." }); return null; }
  return next;
}

app.put("/api/db/:col/:id", checkWrite, h(async (req, res) => {
  const { col, id } = req.params;
  const data = col === "usuarios" ? await mergeUsuario(req, res, req.body) : req.body;
  if (!data) return;
  await guardar(col, id, data);
  if (col === "usuarios" && data.activo === false) await cerrarSesionesDe(id);
  res.json({ id });
}));

app.patch("/api/db/:col/:id", checkWrite, h(async (req, res) => {
  const { col, id } = req.params, cur = col === "usuarios" ? await usuario(id) : await getDoc(col, id);
  if (!cur) return res.status(404).json({ message: "No existe." });
  const data = col === "usuarios" ? await mergeUsuario(req, res, { ...publico(cur), ...req.body }) : { ...cur, ...req.body };
  if (!data) return;
  await guardar(col, id, data);
  if (col === "usuarios" && data.activo === false) await cerrarSesionesDe(id);
  res.json({ id });
}));

app.post("/api/db/:col", checkWrite, h(async (req, res) => {
  const { col } = req.params;
  if (col === "usuarios") return res.status(400).json({ message: "Crea los usuarios desde la pestaña Usuarios." });
  const id = crypto.randomBytes(10).toString("hex");
  await guardar(col, id, req.body);
  res.status(201).json({ id });
}));

app.delete("/api/db/:col/:id", checkWrite, h(async (req, res) => {
  const { col, id } = req.params;
  if (col === "usuarios" && id === req.user.id) return res.status(400).json({ message: "No puedes eliminar tu propio usuario." });
  await guardar(col, id, undefined);
  res.status(204).end();
}));

/* ---------- Datos SQL (solo administradores) ---------- */
// Solo consultas de lectura, sin acceso a contraseñas, sesiones ni las tareas privadas de nadie.
const PROHIBIDO = /\b(privados|credenciales|sesiones|cambios|meta|codigos|v_tareas|sqlite_\w+|pragma|attach|detach|load_extension|readfile|writefile|vacuum)\b/i;
const tamano = f => { try { return fs.statSync(f).size; } catch (e) { return 0; } };
async function consultar(texto, max = 500) {
  const q = String(texto || "").trim().replace(/;\s*$/, "");
  if (!/^(select|with)\b/i.test(q)) throw new Error("Solo se permiten consultas que empiezan con SELECT o WITH.");
  if (q.includes(";")) throw new Error("Escribe una sola consulta.");
  if (PROHIBIDO.test(q)) throw new Error("Esa tabla no está disponible para consultas: guarda contraseñas o datos privados.");
  if (q.length > 4000) throw new Error("La consulta es demasiado larga.");
  const r = await store.consulta(`SELECT * FROM (${q}) LIMIT ${max + 1}`);
  return { columnas: r.columnas, filas: r.filas.slice(0, max), total: r.filas.length, truncado: r.filas.length > max };
}
app.get("/api/sql/info", soloAdmin, h(async (req, res) => {
  const porCol = await store.all("SELECT coleccion, COUNT(*) AS n FROM documentos GROUP BY coleccion ORDER BY coleccion");
  // Solo las tablas de Calidad y Producción; las de FDV, Posventa y Acuerdos siguen en la base como archivo.
  const vistas = await Promise.all(Object.keys(VISTAS).filter(v => !/^v_(tareas|fdv|posventa|acuerdos)/.test(v)).map(async v => ({
    nombre: v, filas: Number((await store.get(`SELECT COUNT(*) AS n FROM ${v}`)).n), columnas: (await store.consulta(`SELECT * FROM ${v} LIMIT 1`)).columnas })));
  const resp = BACKUP_DIR && fs.existsSync(BACKUP_DIR) ? fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith(".db")).sort().reverse().slice(0, 10).map(f => ({ archivo: f, tamano: tamano(path.join(BACKUP_DIR, f)) })) : [];
  let tam = 0;
  if (store.archivo) tam = tamano(store.archivo) + tamano(store.archivo + "-wal");
  else { try { const a = await store.get("PRAGMA page_count"), b = await store.get("PRAGMA page_size"); tam = Number(Object.values(a)[0]) * Number(Object.values(b)[0]); } catch (e) { tam = 0; } }
  res.json({ motor: "SQLite " + (await store.get("SELECT sqlite_version() AS v")).v + (EN_NUBE ? " (Turso)" : ""), archivo: store.descripcion, tamano: tam,
    colecciones: porCol.map(r => ({ nombre: r.coleccion, filas: Number(r.n) })), vistas, respaldos: resp, nube: EN_NUBE });
}));
app.post("/api/sql/consulta", soloAdmin, h(async (req, res) => {
  try { res.json(await consultar(req.body?.sql)); } catch (e) { res.status(400).json({ message: e.message }); }
}));
const csvCelda = v => { if (v == null) return ""; const t = String(v); return /[";\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
app.get("/api/sql/vista/:nombre", soloAdmin, h(async (req, res) => {
  const v = req.params.nombre;
  if (!VISTAS[v] || v === "v_tareas") return res.status(404).json({ message: "No existe esa vista." });
  const r = await store.consulta(`SELECT * FROM ${v}`);
  // Separador ";" y marca BOM para que Excel en español lo abra con tildes y en columnas.
  const csv = "﻿" + [r.columnas.join(";"), ...r.filas.map(f => f.map(csvCelda).join(";"))].join("\r\n");
  res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="intramet-${v}-${new Date().toISOString().slice(0, 10)}.csv"` });
  res.send(csv);
}));
// Copia de la base SQL para abrirla con DB Browser for SQLite (solo en esta PC): sin contraseñas, sesiones ni tareas privadas.
app.get("/api/sql/descargar", soloAdmin, (req, res) => {
  if (EN_NUBE) return res.status(501).json({ message: "En la nube la base no se descarga como archivo. Usa “Descargar respaldo de los datos” en tu menú, o las tablas en CSV." });
  const { DatabaseSync } = require("node:sqlite");
  const tmp = path.join(DATA_DIR, `descarga-${crypto.randomBytes(6).toString("hex")}.tmp`);
  try {
    store.raw.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    const c = new DatabaseSync(tmp); c.exec("DELETE FROM credenciales; DELETE FROM sesiones; DELETE FROM privados; DELETE FROM cambios; DROP VIEW IF EXISTS v_tareas; VACUUM;"); c.close();
    res.download(tmp, `intramet-${new Date().toISOString().slice(0, 10)}.db`, err => {
      fs.rm(tmp, { force: true }, () => {});
      if (err && !res.headersSent) res.status(500).json({ message: "No se pudo enviar la copia." });
    });
  } catch (e) { fs.rm(tmp, { force: true }, () => {}); res.status(500).json({ message: "No se pudo preparar la copia: " + e.message }); }
});

// Descarga de todos los datos compartidos (respaldo manual, solo administradores).
app.get("/api/respaldo", soloAdmin, h(async (req, res) => {
  const datos = Object.fromEntries(COLS.map(c => [c, {}]));
  (await store.all("SELECT coleccion, id, datos FROM documentos")).forEach(r => { if (datos[r.coleccion]) datos[r.coleccion][r.id] = preparar(r.coleccion, JSON.parse(r.datos), true); });
  res.set("Content-Disposition", `attachment; filename="intramet-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(datos);
}));

/* ---------- asistente IA (Claude) ---------- */
const claude = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;
const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";

app.get("/api/asistente/estado", (req, res) => res.json({ disponible: !!claude }));

app.post("/api/asistente", h(async (req, res) => {
  if (!claude) return res.status(503).json({ code: "not_configured", message: "Falta ANTHROPIC_API_KEY en la configuración del servidor." });
  const messages = req.body?.messages;
  const ok = Array.isArray(messages) && messages.length > 0 && messages.length <= 40 &&
    messages.every(m => (m.role === "user" || m.role === "assistant") && typeof m.content === "string") &&
    messages[messages.length - 1].role === "user";
  if (!ok) return res.status(400).json({ code: "invalid_request", message: "Mensajes no válidos." });
  try {
    const response = await claude.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: "medium" },
      // Si el modelo declina una pregunta, la API la reintenta con el modelo de respaldo recomendado.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: messages.map(m => ({ role: m.role, content: m.content })),
    });
    if (response.stop_reason === "refusal") {
      return res.json({ text: "No puedo responder esa pregunta. Intenta formularla de otra manera.", truncated: false });
    }
    const text = response.content.filter(b => b.type === "text").map(b => b.text).join("");
    res.json({ text, truncated: response.stop_reason === "max_tokens" });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) return res.status(502).json({ code: "auth_error", message: "La clave de API de Anthropic no es válida." });
    if (err instanceof Anthropic.RateLimitError) return res.status(429).json({ code: "rate_limited", message: "Demasiadas consultas seguidas." });
    if (err instanceof Anthropic.APIConnectionError) return res.status(502).json({ code: "connection_error", message: "No hay conexión con el servicio de Claude." });
    if (err instanceof Anthropic.APIError) return res.status(502).json({ code: "api_error", message: err.message });
    throw err;
  }
}));

// Errores no previstos: se registran y se responde un mensaje claro.
app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return;
  if (err?.publico) return res.status(500).json({ message: err.message });
  const db = /TURSO|libsql|SQLITE|database|fetch failed/i.test(String(err?.message || err));
  res.status(500).json({ message: db ? "No hay conexión con la base de datos. Intenta de nuevo en un momento." : "Error interno del servidor." });
});

module.exports = { app, iniciar, store, EN_NUBE, PORT, MODEL, claude: !!claude, usuarios, hayAdmin };

// Servidor de Intramet: sirve la página (y la app del celular), guarda los datos en una
// base de datos SQL (SQLite, archivo data/intramet.db), controla quién entra y qué puede
// modificar cada usuario, avisa los cambios en tiempo real y atiende el asistente IA.
require("dotenv").config();
// node:sqlite viene incluido en Node.js; se silencia su aviso de "experimental".
const emitWarning = process.emitWarning;
process.emitWarning = (w, ...a) => String(w?.message || w).includes("SQLite") ? undefined : emitWarning.call(process, w, ...a);
let DatabaseSync;
try { ({ DatabaseSync } = require("node:sqlite")); }
catch (e) { console.error("\nEsta versión necesita Node.js 22.13 o superior (incluye la base de datos SQL).\nDescarga la versión LTS actual en https://nodejs.org e instálala.\n"); process.exit(1); }
const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const Anthropic = require("@anthropic-ai/sdk");

const PORT = Number(process.env.PORT) || 3000;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, "data", "intramet.db");
const DATA_DIR = path.dirname(DB_FILE);
// Datos iniciales: solo se leen la primera vez, cuando la base SQL está vacía.
const SEED_FILE = process.env.DATA_FILE || path.join(__dirname, "data", "db.json");
const BACKUP_DIR = path.join(DATA_DIR, "respaldos");
const COLS = ["opps", "observaciones", "personal", "acuerdos", "fdv", "posventa", "produccion", "auditorias", "usuarios", "config"];
// Colecciones privadas: cada usuario solo recibe y modifica las suyas (tareas y revisión semanal).
const PRIV = ["mis_tareas", "mis_semanas"];
const ID_RE = /^[A-Za-z0-9_\-.~:@+]{1,120}$/;
const SESSION_DAYS = 30;

/* ---------- permisos ----------
   Todos los usuarios ven todos los datos; solo modifican las áreas con permiso "editar". */
const MODS = ["calidad", "fdv", "produccion", "posventa", "pago", "acuerdos", "usuarios"];
const COL_MOD = { opps: "calidad", observaciones: "calidad", fdv: "fdv", produccion: "produccion", posventa: "posventa", personal: "pago", acuerdos: "acuerdos", usuarios: "usuarios", auditorias: "calidad" };
const docMod = (col, id) => col === "config" ? ({ fdvPlantillas: "fdv", record: "produccion", alertas: "calidad" }[id] || "pago") : COL_MOD[col];
const allPerms = v => Object.fromEntries(MODS.map(m => [m, v]));

/* ---------- datos (SQL) ----------
   Cada registro es una fila de la tabla "documentos" (colección, id y el contenido en JSON).
   Las vistas v_* muestran esos mismos datos en columnas, para consultarlos con SQL, Excel o Power BI. */
fs.mkdirSync(DATA_DIR, { recursive: true });
const sql = new DatabaseSync(DB_FILE);
sql.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS documentos (coleccion TEXT NOT NULL, id TEXT NOT NULL, datos TEXT NOT NULL, actualizado TEXT NOT NULL DEFAULT (datetime('now','localtime')), PRIMARY KEY (coleccion, id)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS privados (usuario TEXT NOT NULL, coleccion TEXT NOT NULL, id TEXT NOT NULL, datos TEXT NOT NULL, actualizado TEXT NOT NULL DEFAULT (datetime('now','localtime')), PRIMARY KEY (usuario, coleccion, id)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS sesiones (sid TEXT PRIMARY KEY, usuario TEXT NOT NULL, expira INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS credenciales (usuario TEXT PRIMARY KEY, hash TEXT, salt TEXT, token_enlace TEXT);
`);
const j = (campo, alias) => `json_extract(datos, '$.${campo}') AS ${alias}`;
const VISTAS = {
  v_opp: `SELECT ${j("numero", "opp")}, ${j("marca", "marca")}, ${j("modelo", "modelo")}, ${j("color", "color")}, ${j("chasisLlegada", "chasis_llegada")}, ${j("chasisSalida", "chasis_salida")}, actualizado FROM documentos WHERE coleccion = 'opps'`,
  v_opp_items: `SELECT json_extract(d.datos, '$.numero') AS opp, i.key AS item, json_extract(i.value, '$.estado') AS estado_dea, json_extract(i.value, '$.entrega') AS fecha_entrega, json_extract(i.value, '$.recepcion') AS fecha_recepcion, json_extract(i.value, '$.responsable') AS responsable FROM documentos d, json_each(d.datos, '$.items') i WHERE d.coleccion = 'opps'`,
  v_observaciones: `SELECT id, ${j("opp", "opp")}, ${j("item", "item")}, ${j("responsable", "responsable")}, ${j("fechaObs", "fecha_observacion")}, ${j("fechaSub", "fecha_subsanacion")}, ${j("motivo", "motivo")} FROM documentos WHERE coleccion = 'observaciones'`,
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
Object.entries(VISTAS).forEach(([n, q]) => sql.exec(`DROP VIEW IF EXISTS ${n}; CREATE VIEW ${n} AS ${q};`));

const qPut = sql.prepare("INSERT INTO documentos (coleccion, id, datos, actualizado) VALUES (?, ?, ?, datetime('now','localtime')) ON CONFLICT (coleccion, id) DO UPDATE SET datos = excluded.datos, actualizado = excluded.actualizado");
const qDel = sql.prepare("DELETE FROM documentos WHERE coleccion = ? AND id = ?");
const qPutPriv = sql.prepare("INSERT INTO privados (usuario, coleccion, id, datos, actualizado) VALUES (?, ?, ?, ?, datetime('now','localtime')) ON CONFLICT (usuario, coleccion, id) DO UPDATE SET datos = excluded.datos, actualizado = excluded.actualizado");
const qDelPriv = sql.prepare("DELETE FROM privados WHERE usuario = ? AND coleccion = ? AND id = ?");
const tx = fn => { sql.exec("BEGIN"); try { fn(); sql.exec("COMMIT"); } catch (e) { sql.exec("ROLLBACK"); throw e; } };

// Primera vez: pasa los datos iniciales (data/db.json) a la base SQL.
if (!sql.prepare("SELECT COUNT(*) AS n FROM documentos").get().n && fs.existsSync(SEED_FILE)) {
  const seed = JSON.parse(fs.readFileSync(SEED_FILE, "utf8"));
  let n = 0;
  tx(() => COLS.forEach(c => Object.entries(seed[c] || {}).forEach(([id, d]) => { qPut.run(c, id, JSON.stringify(d)); n++; })));
  console.log(`\nBase de datos SQL creada en ${DB_FILE} con ${n} registros de ${path.basename(SEED_FILE)}.`);
}

// Las contraseñas (cifradas) y los códigos de enlace van en la tabla "credenciales", nunca junto a los datos.
const SECRETOS = ["hash", "salt", "invToken"];
const qCred = sql.prepare("INSERT INTO credenciales (usuario, hash, salt, token_enlace) VALUES (?, ?, ?, ?) ON CONFLICT (usuario) DO UPDATE SET hash = excluded.hash, salt = excluded.salt, token_enlace = excluded.token_enlace");
tx(() => sql.prepare("SELECT id, datos FROM documentos WHERE coleccion = 'usuarios'").all().forEach(r => {
  const u = JSON.parse(r.datos);
  if (!SECRETOS.some(k => k in u)) return;
  qCred.run(r.id, u.hash || null, u.salt || null, u.invToken || null);
  SECRETOS.forEach(k => delete u[k]); qPut.run("usuarios", r.id, JSON.stringify(u));
}));

// En memoria se mantiene una copia para responder rápido; cada cambio se escribe al instante en SQL.
const db = Object.fromEntries(COLS.map(c => [c, {}]));
sql.prepare("SELECT coleccion, id, datos FROM documentos").all().forEach(r => { if (db[r.coleccion]) db[r.coleccion][r.id] = JSON.parse(r.datos); });
sql.prepare("SELECT usuario, hash, salt, token_enlace FROM credenciales").all().forEach(c => {
  const u = db.usuarios[c.usuario]; if (!u) return;
  if (c.hash) { u.hash = c.hash; u.salt = c.salt; }
  if (c.token_enlace) u.invToken = c.token_enlace;
});
const priv = {};
sql.prepare("SELECT usuario, coleccion, id, datos FROM privados").all().forEach(r => { ((priv[r.usuario] ||= {})[r.coleccion] ||= {})[r.id] = JSON.parse(r.datos); });
const privDe = uid => Object.fromEntries(PRIV.map(c => [c, priv[uid]?.[c] || {}]));

// Un respaldo de la base por día (al arrancar y con el primer cambio de cada día).
let backupDay = "";
function backup() {
  const day = new Date().toISOString().slice(0, 10);
  if (day === backupDay) return;
  backupDay = day;
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const f = path.join(BACKUP_DIR, `intramet-${day}.db`);
  if (!fs.existsSync(f)) sql.exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`);
}
backup();

// Escribe en SQL el estado actual de un registro (o lo borra si ya no existe).
function save(col, id) {
  backup();
  const d = db[col][id];
  if (d === undefined) { qDel.run(col, id); if (col === "usuarios") sql.prepare("DELETE FROM credenciales WHERE usuario = ?").run(id); return; }
  if (col !== "usuarios") { qPut.run(col, id, JSON.stringify(d)); return; }
  const limpio = { ...d }; SECRETOS.forEach(k => delete limpio[k]);
  tx(() => { qPut.run(col, id, JSON.stringify(limpio)); qCred.run(id, d.hash || null, d.salt || null, d.invToken || null); });
}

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
const publico = (u, admin = true) => { if (!u) return null; const { hash, salt, invToken, ...r } = u; if (!admin) { delete r.dni; delete r.telefono; } return r; };
const publicDb = (admin = true) => ({ ...db, usuarios: Object.fromEntries(Object.entries(db.usuarios).map(([k, u]) => [k, publico(u, admin)])) });
const CORREO_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const sinSecretos = u => { const r = { ...u }; ["hash", "salt", "invToken"].forEach(k => delete r[k]); return r; };
const nuevoToken = () => crypto.randomBytes(18).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24).padEnd(24, "x");
const permisosDe = u => ({ ...allPerms("ver"), ...(u.permisos || {}) });
const esAdmin = u => permisosDe(u).usuarios === "editar";

// Primer arranque: si .env trae ADMIN_EMAIL y ADMIN_PASSWORD, se crea ese administrador.
// Si no, la página pide crear la cuenta de administrador con correo y contraseña la primera vez que se abre.
const hayAdmin = () => Object.values(db.usuarios).some(u => u.hash && esAdmin(u) && u.activo !== false);
const idDeCorreo = c => { let id = c.split("@")[0].replace(/[^a-z0-9_-]/g, "-").slice(0, 40) || "usuario"; for (let i = 2; db.usuarios[id]; i++) id = id.replace(/-\d+$/, "") + "-" + i; return id; };
if (!hayAdmin() && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
  const c = process.env.ADMIN_EMAIL.trim().toLowerCase(), id = idDeCorreo(c);
  db.usuarios[id] = { usuario: c, correo: c, nombre: "Administrador", rol: "Administrador", cargo: "", permisos: allPerms("editar"), activo: true, estado: "activo", ...hashClave(process.env.ADMIN_PASSWORD) };
  save("usuarios", id);
  console.log(`\nSe creó el administrador ${c} con la contraseña de ADMIN_PASSWORD.\n`);
}

const sessions = {};
sql.prepare("DELETE FROM sesiones WHERE expira < ?").run(Date.now());
sql.prepare("SELECT sid, usuario, expira FROM sesiones").all().forEach(r => { sessions[r.sid] = { uid: r.usuario, exp: r.expira }; });
const qSes = sql.prepare("INSERT OR REPLACE INTO sesiones (sid, usuario, expira) VALUES (?, ?, ?)");
const saveSessions = () => tx(() => { sql.exec("DELETE FROM sesiones"); Object.entries(sessions).forEach(([sid, v]) => qSes.run(sid, v.uid, v.exp)); });
const cookies = req => Object.fromEntries((req.headers.cookie || "").split(";").map(c => c.trim().split("=")).filter(p => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join("="))]));
function sessionUser(req) {
  const sid = cookies(req).sid, s = sid && sessions[sid];
  if (!s || s.exp < Date.now()) return null;
  const u = db.usuarios[s.uid];
  if (!u || u.activo === false) return null;
  return { id: s.uid, ...u };
}
const sessionInfo = u => ({ id: u.id, usuario: u.usuario, nombre: u.nombre, correo: u.correo || "", rol: u.rol, cargo: u.cargo || "", permisos: permisosDe(u) });
function abrirSesion(res, uid) {
  const sid = crypto.randomBytes(32).toString("hex");
  sessions[sid] = { uid, exp: Date.now() + SESSION_DAYS * 864e5 };
  saveSessions();
  res.set("Set-Cookie", `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}`);
}

/* ---------- tiempo real (Server-Sent Events) ---------- */
const clients = new Set();
function change(col, id, data) {
  save(col, id);
  const msg = admin => `event: change\ndata: ${JSON.stringify({ col, id, data: col === "usuarios" ? publico(data, admin) : data })}\n\n`;
  const m = { true: msg(true), false: col === "usuarios" ? msg(false) : msg(true) };
  clients.forEach(res => res.write(m[esAdmin(db.usuarios[res.uid] || {})]));
}

/* ---------- app ---------- */
const app = express();
app.use(express.json({ limit: "5mb" }));
app.use(express.static(path.join(__dirname, "public")));

const intentos = new Map();
// Limita los intentos fallidos por IP (contraseñas y enlaces personales).
function limite(req, res) {
  const ip = req.ip, n = intentos.get(ip) || { c: 0, t: Date.now() };
  if (Date.now() - n.t > 15 * 60e3) { n.c = 0; n.t = Date.now(); }
  intentos.set(ip, n);
  if (n.c >= 10) { res.status(429).json({ message: "Demasiados intentos. Espera 15 minutos." }); return null; }
  return n;
}
app.post("/api/login", (req, res) => {
  const n = limite(req, res); if (!n) return;
  const usuario = String(req.body?.usuario || "").trim().toLowerCase();
  const entry = usuario && Object.entries(db.usuarios).find(([, u]) => u.usuario === usuario || (u.correo && u.correo === usuario));
  if (entry && entry[1].estado === "pendiente" && !entry[1].hash) return res.status(401).json({ message: "Aún no activas tu cuenta. Abre el enlace personal que te envió el administrador." });
  if (!entry || !claveOk(entry[1], req.body?.clave)) { n.c++; return res.status(401).json({ message: "Correo o contraseña incorrectos." }); }
  if (entry[1].estado === "solicitud") return res.status(403).json({ message: "Tu solicitud de acceso aún no ha sido aprobada. Te avisarán cuando el administrador la apruebe." });
  if (entry[1].activo === false) return res.status(403).json({ message: "Tu usuario está bloqueado. Habla con el administrador." });
  intentos.delete(req.ip);
  abrirSesion(res, entry[0]);
  res.json(sessionInfo({ id: entry[0], ...entry[1] }));
});

// Estado inicial: si aún no hay administrador, la página muestra "Crear cuenta de administrador".
app.get("/api/inicio", (req, res) => res.json({ configurar: !hayAdmin() }));
app.post("/api/configurar", (req, res) => {
  const n = limite(req, res); if (!n) return;
  if (hayAdmin()) return res.status(403).json({ message: "El administrador ya fue creado. Inicia sesión." });
  const { nombre, correo, clave } = req.body || {}, c = String(correo || "").trim().toLowerCase();
  if (!String(nombre || "").trim()) return res.status(400).json({ message: "Escribe tu nombre." });
  if (!CORREO_RE.test(c)) return res.status(400).json({ message: "Escribe un correo válido." });
  if (String(clave || "").length < 8) return res.status(400).json({ message: "La contraseña del administrador debe tener al menos 8 caracteres." });
  const prev = Object.entries(db.usuarios).find(([, u]) => u.correo === c || u.usuario === c);
  const id = prev ? prev[0] : idDeCorreo(c);
  db.usuarios[id] = { ...(prev ? prev[1] : {}), usuario: c, correo: c, nombre: String(nombre).trim(), rol: "Administrador", cargo: prev?.[1].cargo || "", permisos: allPerms("editar"), activo: true, estado: "activo", ...hashClave(String(clave)) };
  delete db.usuarios[id].invToken;
  change("usuarios", id, db.usuarios[id]);
  abrirSesion(res, id);
  res.json(sessionInfo({ id, ...db.usuarios[id] }));
});

// Solicitar acceso: la persona se registra con su correo y contraseña; entra cuando un administrador la aprueba.
app.post("/api/solicitar", (req, res) => {
  const n = limite(req, res); if (!n) return;
  const { nombre, correo, clave, cargo, dni, telefono } = req.body || {}, c = String(correo || "").trim().toLowerCase();
  if (!String(nombre || "").trim()) return res.status(400).json({ message: "Escribe tu nombre y apellido." });
  if (!CORREO_RE.test(c)) return res.status(400).json({ message: "Escribe un correo válido." });
  if (String(clave || "").length < 6) return res.status(400).json({ message: "La contraseña debe tener al menos 6 caracteres." });
  n.c++;
  if (correoUsado(c)) return res.status(400).json({ message: "Ese correo ya está registrado. Inicia sesión o pide al administrador un enlace nuevo." });
  if (Object.values(db.usuarios).filter(u => u.estado === "solicitud").length >= 50) return res.status(429).json({ message: "Hay demasiadas solicitudes pendientes. Pide al administrador que las revise." });
  const id = idDeCorreo(c);
  db.usuarios[id] = { usuario: c, correo: c, nombre: String(nombre).trim().slice(0, 80), cargo: String(cargo || "").trim().slice(0, 80), dni: String(dni || "").trim().slice(0, 12), telefono: String(telefono || "").trim().slice(0, 20),
    rol: "Técnico (solo ver)", permisos: allPerms("ver"), activo: true, estado: "solicitud", creado: new Date().toISOString().slice(0, 10), ...hashClave(String(clave)) };
  change("usuarios", id, db.usuarios[id]);
  res.status(201).json({ ok: true });
});

// Enlace personal: muestra a quién pertenece y permite crear la contraseña. Al usarse, deja de valer.
const porToken = t => /^[a-z0-9]{20,40}$/.test(t || "") ? Object.entries(db.usuarios).find(([, u]) => u.invToken && u.invToken === t) : null;
app.get("/api/invitacion/:token", (req, res) => {
  const n = limite(req, res); if (!n) return;
  const e = porToken(req.params.token);
  if (!e) { n.c++; return res.status(404).json({ message: "Este enlace ya no es válido. Pide uno nuevo al administrador." }); }
  if (e[1].activo === false) return res.status(403).json({ message: "Tu acceso está bloqueado. Habla con el administrador." });
  res.json({ nombre: e[1].nombre, correo: e[1].correo || e[1].usuario, rol: e[1].rol, cargo: e[1].cargo || "" });
});
app.post("/api/invitacion/:token", (req, res) => {
  const n = limite(req, res); if (!n) return;
  const e = porToken(req.params.token);
  if (!e) { n.c++; return res.status(404).json({ message: "Este enlace ya no es válido. Pide uno nuevo al administrador." }); }
  if (e[1].activo === false) return res.status(403).json({ message: "Tu acceso está bloqueado. Habla con el administrador." });
  if (String(req.body?.clave || "").length < 6) return res.status(400).json({ message: "La contraseña debe tener al menos 6 caracteres." });
  const [id, u] = e;
  Object.assign(u, hashClave(String(req.body.clave)), { estado: "activo", activado: new Date().toISOString() });
  delete u.invToken;
  Object.keys(sessions).forEach(s => { if (sessions[s].uid === id) delete sessions[s]; });
  intentos.delete(req.ip);
  abrirSesion(res, id);
  change("usuarios", id, u);
  res.json(sessionInfo({ id, ...u }));
});

app.post("/api/logout", (req, res) => {
  const sid = cookies(req).sid;
  if (sid && sessions[sid]) { delete sessions[sid]; saveSessions(); }
  res.set("Set-Cookie", "sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
  res.status(204).end();
});

// Todo lo demás en /api necesita sesión.
app.use("/api", (req, res, next) => {
  const u = sessionUser(req);
  if (!u) return res.status(401).json({ message: "Inicia sesión." });
  req.user = u;
  next();
});

app.get("/api/sesion", (req, res) => res.json(sessionInfo(req.user)));

// Cambiar el propio correo de acceso (pide la contraseña actual).
app.post("/api/mi-correo", (req, res) => {
  const { correo, clave } = req.body || {}, c = String(correo || "").trim().toLowerCase();
  if (!claveOk(req.user, clave)) return res.status(400).json({ message: "La contraseña no es correcta." });
  if (!CORREO_RE.test(c)) return res.status(400).json({ message: "Escribe un correo válido." });
  if (correoUsado(c, req.user.id)) return res.status(400).json({ message: "Ese correo ya lo usa otra persona." });
  const u = db.usuarios[req.user.id]; u.correo = c; u.usuario = c;
  change("usuarios", req.user.id, u);
  res.json({ correo: c });
});

// Direcciones con las que otros equipos pueden entrar a esta página.
app.get("/api/red", (req, res) => {
  const nets = Object.entries(require("os").networkInterfaces()).flatMap(([nombre, xs]) => (xs || []).filter(x => x.family === "IPv4" && !x.internal).map(x => ({ nombre, ip: x.address })));
  res.json({ puerto: PORT, direcciones: nets.map(x => ({ ...x, url: `http://${x.ip}:${PORT}`, tipo: x.ip.startsWith("100.") ? "tailscale" : /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x.ip) ? "red local" : "pública" })), publica: process.env.PUBLIC_URL || "" });
});

app.post("/api/mi-clave", (req, res) => {
  const { actual, nueva } = req.body || {};
  if (!claveOk(req.user, actual)) return res.status(400).json({ message: "La contraseña actual no es correcta." });
  if (String(nueva || "").length < 6) return res.status(400).json({ message: "La nueva contraseña debe tener al menos 6 caracteres." });
  Object.assign(db.usuarios[req.user.id], hashClave(String(nueva)));
  save("usuarios", req.user.id);
  res.status(204).end();
});

const soloAdmin = (req, res, next) => esAdmin(req.user) ? next() : res.status(403).json({ message: "Solo un administrador puede hacer esto." });

const correoUsado = (correo, salvo) => Object.entries(db.usuarios).some(([k, x]) => k !== salvo && (x.correo === correo || x.usuario === correo));
// Registra a una persona con sus datos. Si no se da contraseña, queda pendiente hasta que abra su enlace personal.
app.post("/api/usuarios", soloAdmin, (req, res) => {
  const { nombre, correo, dni, telefono, clave, rol, cargo, permisos } = req.body || {};
  const c = String(correo || "").trim().toLowerCase();
  if (!CORREO_RE.test(c)) return res.status(400).json({ message: "Escribe un correo válido." });
  if (correoUsado(c)) return res.status(400).json({ message: "Ese correo ya está registrado." });
  if (!String(nombre || "").trim()) return res.status(400).json({ message: "Escribe el nombre." });
  if (clave && String(clave).length < 6) return res.status(400).json({ message: "La contraseña debe tener al menos 6 caracteres." });
  let id = c.split("@")[0].replace(/[^a-z0-9_-]/g, "-").slice(0, 40) || "usuario";
  for (let i = 2; db.usuarios[id]; i++) id = id.replace(/-\d+$/, "") + "-" + i;
  const token = clave ? null : nuevoToken();
  db.usuarios[id] = { usuario: c, correo: c, nombre: String(nombre).trim(), dni: String(dni || "").trim(), telefono: String(telefono || "").trim(),
    rol: String(rol || ""), cargo: String(cargo || ""), permisos: { ...allPerms("ver"), ...(isObj(permisos) ? permisos : {}) }, activo: true, creado: new Date().toISOString().slice(0, 10),
    ...(clave ? { estado: "activo", ...hashClave(String(clave)) } : { estado: "pendiente", invToken: token }) };
  change("usuarios", id, db.usuarios[id]);
  res.status(201).json({ id, token });
});

// Devuelve el enlace personal de una persona; con {nuevo:true} lo cambia y el anterior deja de valer.
app.post("/api/usuarios/:id/enlace", soloAdmin, (req, res) => {
  const u = db.usuarios[req.params.id];
  if (!u) return res.status(404).json({ message: "No existe ese usuario." });
  if (req.params.id === req.user.id) return res.status(400).json({ message: "Tu propio enlace no es necesario: ya tienes sesión." });
  if (!u.invToken || req.body?.nuevo) { u.invToken = nuevoToken(); save("usuarios", req.params.id); }
  res.json({ token: u.invToken });
});

app.post("/api/usuarios/:id/clave", soloAdmin, (req, res) => {
  const u = db.usuarios[req.params.id];
  if (!u) return res.status(404).json({ message: "No existe ese usuario." });
  if (String(req.body?.clave || "").length < 6) return res.status(400).json({ message: "La contraseña debe tener al menos 6 caracteres." });
  Object.assign(u, hashClave(String(req.body.clave)));
  Object.keys(sessions).forEach(s => { if (sessions[s].uid === req.params.id) delete sessions[s]; });
  saveSessions(); save("usuarios", req.params.id);
  res.status(204).end();
});

app.get("/api/stream", (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.flushHeaders();
  res.uid = req.user.id;
  res.write(`event: snapshot\ndata: ${JSON.stringify({ ...publicDb(esAdmin(req.user)), ...privDe(req.user.id) })}\n\n`);
  clients.add(res);
  const ping = setInterval(() => res.write(": ping\n\n"), 25000);
  req.on("close", () => { clearInterval(ping); clients.delete(res); });
});

const isObj = v => v && typeof v === "object" && !Array.isArray(v);
// Revisa colección, identificador y que el usuario pueda editar esa área.
const checkWrite = (req, res, next) => {
  const { col, id } = req.params;
  if (id && !ID_RE.test(id)) return res.status(400).json({ message: "Identificador no válido." });
  if (PRIV.includes(col)) return req.method !== "DELETE" && !isObj(req.body) ? res.status(400).json({ message: "Se esperaba un objeto." }) : privWrite(req, res);
  if (!COLS.includes(col)) return res.status(400).json({ message: "Colección no válida." });
  const mod = docMod(col, id);
  if (permisosDe(req.user)[mod] !== "editar") return res.status(403).json({ message: `Tu usuario solo puede ver esta área (${mod}).` });
  if (req.method !== "DELETE" && !isObj(req.body)) return res.status(400).json({ message: "Se esperaba un objeto." });
  next();
};
// Tareas y revisión semanal: cada usuario escribe solo las suyas y el cambio se avisa solo a sus pantallas.
function privWrite(req, res) {
  const { col } = req.params, uid = req.user.id, m = req.method;
  const mine = ((priv[uid] ||= {})[col] ||= {});
  const id = m === "POST" ? crypto.randomBytes(10).toString("hex") : req.params.id;
  if (m === "PATCH" && !mine[id]) return res.status(404).json({ message: "No existe." });
  if (m === "DELETE") { delete mine[id]; qDelPriv.run(uid, col, id); }
  else {
    if (Object.keys(mine).length >= 2000 && !mine[id]) return res.status(400).json({ message: "Llegaste al máximo de registros. Elimina tareas hechas." });
    mine[id] = m === "PATCH" ? { ...mine[id], ...req.body } : req.body;
    qPutPriv.run(uid, col, id, JSON.stringify(mine[id]));
  }
  const msg = `event: change\ndata: ${JSON.stringify({ col, id, data: mine[id] ?? null })}\n\n`;
  clients.forEach(c => { if (c.uid === uid) c.write(msg); });
  return m === "DELETE" ? res.status(204).end() : res.status(m === "POST" ? 201 : 200).json({ id });
}
// Cambios a usuarios: nunca tocan la contraseña ni el nombre de usuario, y nadie se quita a sí mismo el acceso de administrador.
function mergeUsuario(req, res, data) {
  const { id } = req.params, cur = db.usuarios[id];
  if (!cur) { res.status(400).json({ message: "Crea los usuarios desde la pestaña Usuarios." }); return null; }
  const correo = data.correo === undefined ? cur.correo : String(data.correo || "").trim().toLowerCase();
  if (correo !== cur.correo && (!CORREO_RE.test(correo) || correoUsado(correo, id))) { res.status(400).json({ message: "Ese correo no es válido o ya está registrado." }); return null; }
  const next = { ...cur, nombre: String(data.nombre ?? cur.nombre), rol: String(data.rol ?? cur.rol), cargo: String(data.cargo ?? cur.cargo ?? ""),
    correo, usuario: cur.correo && cur.usuario === cur.correo ? correo : cur.usuario, dni: String(data.dni ?? cur.dni ?? "").trim(), telefono: String(data.telefono ?? cur.telefono ?? "").trim(),
    permisos: { ...allPerms("ver"), ...(isObj(data.permisos) ? data.permisos : cur.permisos) }, activo: data.activo !== false,
    estado: cur.estado === "solicitud" && data.estado === "activo" ? "activo" : cur.estado };
  if (id === req.user.id && (next.permisos.usuarios !== "editar" || !next.activo)) { res.status(400).json({ message: "No puedes quitarte tu propio acceso de administrador." }); return null; }
  return next;
}

app.put("/api/db/:col/:id", checkWrite, (req, res) => {
  const { col, id } = req.params;
  const data = col === "usuarios" ? mergeUsuario(req, res, req.body) : req.body;
  if (!data) return;
  db[col][id] = data;
  change(col, id, data);
  res.json({ id });
});

app.patch("/api/db/:col/:id", checkWrite, (req, res) => {
  const { col, id } = req.params, cur = db[col][id];
  if (!cur) return res.status(404).json({ message: "No existe." });
  const data = col === "usuarios" ? mergeUsuario(req, res, { ...publico(cur), ...req.body }) : { ...cur, ...req.body };
  if (!data) return;
  db[col][id] = data;
  change(col, id, data);
  res.json({ id });
});

app.post("/api/db/:col", checkWrite, (req, res) => {
  const { col } = req.params;
  if (col === "usuarios") return res.status(400).json({ message: "Crea los usuarios desde la pestaña Usuarios." });
  const id = crypto.randomBytes(10).toString("hex");
  db[col][id] = req.body;
  change(col, id, req.body);
  res.status(201).json({ id });
});

app.delete("/api/db/:col/:id", checkWrite, (req, res) => {
  const { col, id } = req.params;
  if (col === "usuarios" && id === req.user.id) return res.status(400).json({ message: "No puedes eliminar tu propio usuario." });
  delete db[col][id];
  if (col === "usuarios") { Object.keys(sessions).forEach(s => { if (sessions[s].uid === id) delete sessions[s]; }); saveSessions(); delete priv[id]; sql.prepare("DELETE FROM privados WHERE usuario = ?").run(id); }
  change(col, id, null);
  res.status(204).end();
});

/* ---------- Datos SQL (solo administradores) ---------- */
// Las consultas usan una conexión de solo lectura y no pueden ver contraseñas, sesiones ni las tareas privadas de nadie.
const PROHIBIDO = /\b(privados|credenciales|sesiones|v_tareas|sqlite_\w+|pragma|attach|load_extension|readfile|writefile)\b/i;
const tamano = f => { try { return fs.statSync(f).size; } catch (e) { return 0; } };
const COL_SQL = (st, filas) => { try { return st.columns().map(c => c.name); } catch (e) { return filas[0] ? Object.keys(filas[0]) : []; } };
function consultar(texto, max = 500) {
  const q = String(texto || "").trim().replace(/;\s*$/, "");
  if (!/^(select|with)\b/i.test(q)) throw new Error("Solo se permiten consultas que empiezan con SELECT o WITH.");
  if (q.includes(";")) throw new Error("Escribe una sola consulta.");
  if (PROHIBIDO.test(q)) throw new Error("Esa tabla no está disponible para consultas: guarda contraseñas o datos privados.");
  if (q.length > 4000) throw new Error("La consulta es demasiado larga.");
  const ro = new DatabaseSync(DB_FILE, { readOnly: true });
  try {
    const st = ro.prepare(q), filas = [], ini = Date.now(); let total = 0;
    for (const f of st.iterate()) { total++; if (filas.length < max) filas.push(f); if (Date.now() - ini > 5000) throw new Error("La consulta tardó demasiado."); if (total > 200000) break; }
    return { columnas: COL_SQL(st, filas), filas: filas.map(f => Object.values(f)), total, truncado: total > max };
  } finally { ro.close(); }
}
app.get("/api/sql/info", soloAdmin, (req, res) => {
  const n = t => sql.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  const porCol = sql.prepare("SELECT coleccion, COUNT(*) AS n FROM documentos GROUP BY coleccion ORDER BY coleccion").all();
  // Solo las tablas de Calidad y Producción; las de FDV, Posventa y Acuerdos siguen en la base como archivo.
  const vistas = Object.keys(VISTAS).filter(v => !/^v_(tareas|fdv|posventa|acuerdos)/.test(v)).map(v => ({ nombre: v, filas: n(v), columnas: COL_SQL(sql.prepare(`SELECT * FROM ${v} LIMIT 1`), sql.prepare(`SELECT * FROM ${v} LIMIT 1`).all()) }));
  const resp = fs.existsSync(BACKUP_DIR) ? fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith(".db")).sort().reverse().slice(0, 10).map(f => ({ archivo: f, tamano: tamano(path.join(BACKUP_DIR, f)) })) : [];
  res.json({ motor: "SQLite " + sql.prepare("SELECT sqlite_version() AS v").get().v, archivo: DB_FILE, tamano: tamano(DB_FILE) + tamano(DB_FILE + "-wal"),
    colecciones: porCol.map(r => ({ nombre: r.coleccion, filas: r.n })), vistas, respaldos: resp });
});
app.post("/api/sql/consulta", soloAdmin, (req, res) => {
  try { res.json(consultar(req.body?.sql)); } catch (e) { res.status(400).json({ message: e.message }); }
});
const csvCelda = v => { if (v == null) return ""; const t = String(v); return /[";\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
app.get("/api/sql/vista/:nombre", soloAdmin, (req, res) => {
  const v = req.params.nombre;
  if (!VISTAS[v] || v === "v_tareas") return res.status(404).json({ message: "No existe esa vista." });
  const st = sql.prepare(`SELECT * FROM ${v}`), filas = st.all(), cols = COL_SQL(st, filas);
  // Separador ";" y marca BOM para que Excel en español lo abra con tildes y en columnas.
  const csv = "\ufeff" + [cols.join(";"), ...filas.map(f => cols.map(c => csvCelda(f[c])).join(";"))].join("\r\n");
  res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="intramet-${v}-${new Date().toISOString().slice(0, 10)}.csv"` });
  res.send(csv);
});
// Copia de la base SQL para abrirla con DB Browser for SQLite: sin contraseñas, sesiones ni tareas privadas.
app.get("/api/sql/descargar", soloAdmin, (req, res) => {
  const tmp = path.join(DATA_DIR, `descarga-${crypto.randomBytes(6).toString("hex")}.tmp`);
  try {
    sql.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    const c = new DatabaseSync(tmp); c.exec("DELETE FROM credenciales; DELETE FROM sesiones; DELETE FROM privados; DROP VIEW IF EXISTS v_tareas; VACUUM;"); c.close();
    res.download(tmp, `intramet-${new Date().toISOString().slice(0, 10)}.db`, err => {
      fs.rm(tmp, { force: true }, () => {});
      if (err && !res.headersSent) res.status(500).json({ message: "No se pudo enviar la copia." });
    });
  } catch (e) { fs.rm(tmp, { force: true }, () => {}); res.status(500).json({ message: "No se pudo preparar la copia: " + e.message }); }
});

// Descarga de todos los datos (respaldo manual, solo administradores).
app.get("/api/respaldo", soloAdmin, (req, res) => {
  res.set("Content-Disposition", `attachment; filename="intramet-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(publicDb());
});

/* ---------- asistente IA (Claude) ---------- */
const claude = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;
const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";

app.get("/api/asistente/estado", (req, res) => res.json({ disponible: !!claude }));

app.post("/api/asistente", async (req, res) => {
  if (!claude) return res.status(503).json({ code: "not_configured", message: "Falta ANTHROPIC_API_KEY en el archivo .env del servidor." });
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
    console.error(err);
    res.status(500).json({ code: "error", message: "Error interno del servidor." });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  const nets = Object.values(require("os").networkInterfaces()).flat().filter(n => n && n.family === "IPv4" && !n.internal);
  console.log(`\nIntramet funcionando:`);
  console.log(`  En esta PC:      http://localhost:${PORT}`);
  nets.forEach(n => console.log(`  En la red local: http://${n.address}:${PORT}`));
  console.log(`  Base de datos:   SQL · ${DB_FILE}`);
  console.log(`  Usuarios:        ${Object.keys(db.usuarios).length}`);
  if (!hayAdmin()) console.log(`\n  Primera vez: abre la página y crea la cuenta de administrador con tu correo y contraseña.`);
  console.log(`  Asistente IA:    ${claude ? "activo (" + MODEL + ")" : "desactivado (falta ANTHROPIC_API_KEY en .env)"}\n`);
});

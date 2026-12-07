// Acceso a la base de datos SQL con la misma interfaz en dos lugares:
//  - En la nube (Vercel): Turso, una base SQLite en internet. Se activa con TURSO_DATABASE_URL y TURSO_AUTH_TOKEN.
//  - En esta PC: el archivo data/intramet.db con el SQLite que trae Node.js.
// Todas las funciones son asíncronas para que el resto del servidor funcione igual en ambos casos.
const fs = require("fs");
const path = require("path");

function crearTurso(url, authToken) {
  // En internet se usa el cliente web (sin piezas nativas). Una dirección file: sirve para probar en esta PC.
  const { createClient } = url.startsWith("file:") ? require("@libsql/client") : require("@libsql/client/web");
  const c = createClient({ url, authToken });
  const filas = r => r.rows.map(row => Object.fromEntries(r.columns.map((k, i) => [k, row[i]])));
  return {
    tipo: "turso",
    descripcion: "Turso (nube) · " + url.replace(/^libsql:\/\//, "").split("?")[0],
    async all(sql, args = []) { return filas(await c.execute({ sql, args })); },
    async get(sql, args = []) { return (await this.all(sql, args))[0]; },
    async run(sql, args = []) { await c.execute({ sql, args }); },
    async consulta(sql, args = []) { const r = await c.execute({ sql, args }); return { columnas: r.columns, filas: r.rows.map(x => r.columns.map((_, i) => x[i])) }; },
    async batch(stmts) { if (stmts.length) await c.batch(stmts.map(([sql, args = []]) => ({ sql, args })), "write"); },
    async script(sql) { await c.executeMultiple(sql); },
  };
}

function crearLocal(archivo) {
  // node:sqlite viene incluido en Node.js 22.13 o superior; se silencia su aviso de "experimental".
  const emitWarning = process.emitWarning;
  process.emitWarning = (w, ...a) => String(w?.message || w).includes("SQLite") ? undefined : emitWarning.call(process, w, ...a);
  let DatabaseSync;
  try { ({ DatabaseSync } = require("node:sqlite")); }
  catch (e) { console.error("\nEsta versión necesita Node.js 22.13 o superior (incluye la base de datos SQL).\nDescarga la versión LTS actual en https://nodejs.org e instálala.\n"); process.exit(1); }
  fs.mkdirSync(path.dirname(archivo), { recursive: true });
  const sql = new DatabaseSync(archivo);
  sql.exec("PRAGMA journal_mode = WAL;");
  const cache = new Map();
  const st = q => { let s = cache.get(q); if (!s) { s = sql.prepare(q); cache.set(q, s); } return s; };
  return {
    tipo: "local",
    archivo,
    descripcion: "SQLite · " + archivo,
    raw: sql,
    async all(q, args = []) { return st(q).all(...args); },
    async get(q, args = []) { return st(q).get(...args); },
    async run(q, args = []) { st(q).run(...args); },
    async consulta(q, args = []) { const s = sql.prepare(q), filas = s.all(...args); let columnas; try { columnas = s.columns().map(c => c.name); } catch (e) { columnas = filas[0] ? Object.keys(filas[0]) : []; } return { columnas, filas: filas.map(f => columnas.map(c => f[c])) }; },
    async batch(stmts) {
      if (!stmts.length) return;
      sql.exec("BEGIN");
      try { stmts.forEach(([q, args = []]) => st(q).run(...args)); sql.exec("COMMIT"); } catch (e) { sql.exec("ROLLBACK"); throw e; }
    },
    async script(q) { sql.exec(q); },
  };
}

function crearStore() {
  const url = process.env.TURSO_DATABASE_URL;
  if (url) {
    if (!process.env.TURSO_AUTH_TOKEN && !url.startsWith("file:")) throw new Error("Falta TURSO_AUTH_TOKEN (la clave de la base de datos de Turso).");
    return crearTurso(url, process.env.TURSO_AUTH_TOKEN);
  }
  // En Vercel no hay disco donde guardar: sin Turso, los datos se perderían.
  if (process.env.VERCEL) throw new Error("Falta TURSO_DATABASE_URL en Vercel (Settings → Environment Variables).");
  return crearLocal(process.env.DB_FILE || path.join(__dirname, "..", "data", "intramet.db"));
}

module.exports = { crearStore, crearTurso, crearLocal };

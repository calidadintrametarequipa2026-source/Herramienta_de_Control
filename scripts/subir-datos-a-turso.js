// Copia los datos de esta PC (data/intramet.db) a la base de Turso que usa la página en internet.
// Uso (una sola vez):   npm run subir-datos
// Necesita en .env: TURSO_DATABASE_URL y TURSO_AUTH_TOKEN.
// Copia: registros (OPP, observaciones, personal, etc.), usuarios con sus contraseñas cifradas, y tareas privadas.
// No copia sesiones: cada persona vuelve a iniciar sesión una vez en la página de internet.
// Si la base de Turso ya tiene datos, se detiene; para reemplazarlos:  npm run subir-datos -- --reemplazar
require("dotenv").config();
const path = require("path");
const fs = require("fs");
const { crearTurso, crearLocal } = require("../lib/store");

(async () => {
  const url = process.env.TURSO_DATABASE_URL, token = process.env.TURSO_AUTH_TOKEN;
  if (!url || !token) { console.error("\nFaltan TURSO_DATABASE_URL y TURSO_AUTH_TOKEN en el archivo .env.\n"); process.exit(1); }
  const archivo = process.env.DB_FILE || path.join(__dirname, "..", "data", "intramet.db");
  if (!fs.existsSync(archivo)) { console.error(`\nNo encuentro la base de esta PC: ${archivo}\n`); process.exit(1); }

  const local = crearLocal(archivo), nube = crearTurso(url, token);
  // Crea las tablas en Turso con la misma estructura que usa el servidor.
  process.env.TURSO_DATABASE_URL = url;
  const { iniciar } = require("../app");
  await iniciar();

  const ya = Number((await nube.get("SELECT COUNT(*) AS n FROM documentos")).n);
  const reemplazar = process.argv.includes("--reemplazar");
  if (ya && !reemplazar) {
    console.error(`\nLa base de Turso ya tiene ${ya} registros. No se copió nada.\nSi quieres reemplazarlos por los de esta PC: npm run subir-datos -- --reemplazar\n`);
    process.exit(1);
  }

  const docs = await local.all("SELECT coleccion, id, datos, actualizado FROM documentos");
  const creds = await local.all("SELECT usuario, hash, salt, token_enlace FROM credenciales");
  const privs = await local.all("SELECT usuario, coleccion, id, datos, actualizado FROM privados");

  const stmts = [];
  if (reemplazar) stmts.push(["DELETE FROM documentos"], ["DELETE FROM credenciales"], ["DELETE FROM privados"], ["DELETE FROM sesiones"]);
  docs.forEach(r => stmts.push(["INSERT INTO documentos (coleccion, id, datos, actualizado) VALUES (?, ?, ?, ?) ON CONFLICT (coleccion, id) DO UPDATE SET datos = excluded.datos, actualizado = excluded.actualizado", [r.coleccion, r.id, r.datos, r.actualizado]]));
  creds.forEach(r => stmts.push(["INSERT INTO credenciales (usuario, hash, salt, token_enlace) VALUES (?, ?, ?, ?) ON CONFLICT (usuario) DO UPDATE SET hash = excluded.hash, salt = excluded.salt, token_enlace = excluded.token_enlace", [r.usuario, r.hash, r.salt, r.token_enlace]]));
  privs.forEach(r => stmts.push(["INSERT INTO privados (usuario, coleccion, id, datos, actualizado) VALUES (?, ?, ?, ?, ?) ON CONFLICT (usuario, coleccion, id) DO UPDATE SET datos = excluded.datos, actualizado = excluded.actualizado", [r.usuario, r.coleccion, r.id, r.datos, r.actualizado]]));
  // Marca un cambio general para que las pantallas abiertas recarguen todo.
  stmts.push(["INSERT INTO cambios (coleccion, id, usuario) VALUES ('config', '_migracion', NULL)"]);

  console.log(`\nCopiando a Turso: ${docs.length} registros, ${creds.length} contraseñas, ${privs.length} tareas privadas…`);
  for (let i = 0; i < stmts.length; i += 200) {
    await nube.batch(stmts.slice(i, i + 200));
    process.stdout.write(`  ${Math.min(i + 200, stmts.length)} de ${stmts.length}\r`);
  }
  const porCol = await nube.all("SELECT coleccion, COUNT(*) AS n FROM documentos GROUP BY coleccion ORDER BY coleccion");
  console.log("\n\nListo. En Turso quedaron:");
  porCol.forEach(r => console.log(`  ${r.coleccion.padEnd(15)} ${r.n}`));
  console.log("\nTus datos de esta PC no se tocaron.\n");
  process.exit(0);
})().catch(e => { console.error("\nNo se pudo copiar:", e.message, "\n"); process.exit(1); });

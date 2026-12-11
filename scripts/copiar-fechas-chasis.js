// Copia UNA VEZ a cada OPP las fechas de llegada y salida del chasis que hasta ahora se tomaban de Producción,
// para poder quitar Producción de la página sin perder esa información.
//   Llegada = la primera fecha del programa de Producción (plan o real de cualquier etapa).
//   Salida  = la salida de planta registrada en Producción o, si no hay, el inicio de garantía en Posventa.
// Solo completa las fechas que la OPP no tiene; nunca cambia una fecha que Calidad ya anotó.
// Uso:  node scripts/copiar-fechas-chasis.js            (muestra qué haría, sin cambiar nada)
//       node scripts/copiar-fechas-chasis.js --aplicar  (guarda los cambios)
// Usa la misma base que npm start: Turso si .env tiene TURSO_DATABASE_URL, si no data/intramet.db.
require("dotenv").config();
const { crearStore } = require("../lib/store");

(async () => {
  const db = crearStore(), aplicar = process.argv.includes("--aplicar");
  console.log(`\nBase: ${db.descripcion}${aplicar ? "" : "   (solo vista previa: no se cambia nada)"}\n`);
  const leer = async col => (await db.all("SELECT id, datos FROM documentos WHERE coleccion = ?", [col])).map(r => ({ id: r.id, ...JSON.parse(r.datos) }));
  const [opps, prod, pv] = await Promise.all([leer("opps"), leer("produccion"), leer("posventa")]);
  const pad2 = n => String(n).padStart(2, "0");
  const prodPorNum = new Map(prod.filter(p => p.tipo === "OPP").map(p => [Number(p.numero), p]));
  const garantia = new Map(pv.map(u => [u.op || u.id, u.inicioGar]));
  const stmts = [];
  let nL = 0, nS = 0;
  for (const o of opps) {
    if (o.serie && o.serie !== "OPP") continue;
    const p = prodPorNum.get(Number(o.numero));
    const fechas = p ? Object.values(p.etapas || {}).flatMap(e => [e.plan?.desarme || e.plan?.inicio, e.plan?.fin, e.real?.desarme || e.real?.inicio, e.real?.fin]).filter(Boolean).sort() : [];
    const llegada = fechas[0] || null;
    const salida = (p && p.salida) || garantia.get("OPP-" + pad2(o.numero)) || null;
    const cambios = {};
    if (!o.chasisLlegada && llegada) { cambios.chasisLlegada = llegada; nL++; }
    if (!o.chasisSalida && salida && (!(o.chasisLlegada || llegada) || salida >= (o.chasisLlegada || llegada))) { cambios.chasisSalida = salida; nS++; }
    if (!Object.keys(cambios).length) continue;
    console.log(`  OPP-${pad2(o.numero)}: ${Object.entries(cambios).map(([k, v]) => `${k === "chasisLlegada" ? "llegada" : "salida"} ${v}`).join(" · ")}`);
    const { id, ...datos } = o;
    stmts.push(["UPDATE documentos SET datos = ?, actualizado = datetime('now','localtime') WHERE coleccion = 'opps' AND id = ?", [JSON.stringify({ ...datos, ...cambios, fechasDesdeProduccion: true }), id]]);
    stmts.push(["INSERT INTO cambios (coleccion, id, usuario) VALUES ('opps', ?, NULL)", [id]]);
  }
  console.log(`\n${nL} fechas de llegada y ${nS} de salida por copiar (${stmts.length / 2} OPP).`);
  if (!aplicar) { console.log("Para guardarlas: node scripts/copiar-fechas-chasis.js --aplicar\n"); return; }
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  console.log("Listo: fechas copiadas a Calidad.\n");
})().catch(e => { console.error("\nError:", e.message, "\n"); process.exit(1); });

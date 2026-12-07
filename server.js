// Enciende Intramet en esta PC (npm start). La aplicación está en app.js; en la nube la usa Vercel (api/index.js).
// Sin TURSO_DATABASE_URL en .env, los datos se guardan en data/intramet.db; con ella, en la base de Turso.
const { app, iniciar, store, EN_NUBE, PORT, MODEL, claude, usuarios, hayAdmin } = require("./app");

iniciar().then(async () => {
  const us = await usuarios();
  app.listen(PORT, "0.0.0.0", () => {
    const nets = Object.values(require("os").networkInterfaces()).flat().filter(n => n && n.family === "IPv4" && !n.internal);
    console.log(`\nIntramet funcionando:`);
    console.log(`  En esta PC:      http://localhost:${PORT}`);
    nets.forEach(n => console.log(`  En la red local: http://${n.address}:${PORT}`));
    console.log(`  Base de datos:   ${store.descripcion}${EN_NUBE ? " (la misma que usa la página en internet)" : ""}`);
    console.log(`  Usuarios:        ${Object.keys(us).length}`);
    if (!hayAdmin(us)) console.log(`\n  Primera vez: abre la página y crea la cuenta de administrador con tu correo y contraseña.`);
    console.log(`  Asistente IA:    ${claude ? "activo (" + MODEL + ")" : "desactivado (falta ANTHROPIC_API_KEY en .env)"}\n`);
  });
}).catch(e => {
  console.error("\nNo se pudo abrir la base de datos:", e.message, "\n");
  process.exit(1);
});

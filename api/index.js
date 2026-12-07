// Punto de entrada en Vercel: todas las direcciones /api/... llegan aquí (ver vercel.json).
// La página (carpeta public) la sirve Vercel directamente.
module.exports = require("../app").app;

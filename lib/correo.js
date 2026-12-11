// Envío de correos (código para cambiar la contraseña) desde un Gmail de la empresa.
// Configuración (en .env de esta PC y en Vercel → Environment Variables):
//   GMAIL_USER=cuenta@gmail.com
//   GMAIL_APP_PASSWORD=la "contraseña de aplicación" de 16 letras que da Google (no la contraseña normal)
// Sin esas dos variables, la página usa el plan B: el pedido le llega al administrador.
const fs = require("fs");

function crearCorreo() {
  // Solo para pruebas: escribe los correos en un archivo en lugar de enviarlos.
  if (process.env.CORREO_PRUEBA_ARCHIVO) {
    return { activo: true, async enviar(m) { fs.appendFileSync(process.env.CORREO_PRUEBA_ARCHIVO, JSON.stringify(m) + "\n"); } };
  }
  const user = (process.env.GMAIL_USER || "").trim(), pass = (process.env.GMAIL_APP_PASSWORD || "").replace(/\s/g, "");
  if (!user || !pass) return { activo: false };
  const nodemailer = require("nodemailer");
  const t = nodemailer.createTransport({ service: "gmail", auth: { user, pass } });
  return {
    activo: true,
    async enviar({ para, asunto, texto, html }) {
      await t.sendMail({ from: `"Intramet Calidad" <${user}>`, to: para, subject: asunto, text: texto, html });
    },
  };
}

// Correo con el código de 6 números para cambiar la contraseña.
function correoCodigo(nombre, codigo, minutos) {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const texto = `Hola ${nombre}:\n\nTu código para cambiar la contraseña de Intramet Calidad es: ${codigo}\n\nVence en ${minutos} minutos. Escríbelo en la página junto con tu nueva contraseña.\n\nSi tú no lo pediste, ignora este correo: tu contraseña no cambia.`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;border:1px solid #dde3ea;border-radius:12px;overflow:hidden">
  <div style="background:#002856;color:#fff;padding:16px 20px;border-bottom:4px solid #ffb600;font-size:18px;font-weight:bold">Intramet · Calidad</div>
  <div style="padding:20px;color:#0d1b2e;font-size:15px;line-height:1.5">
    <p>Hola <b>${esc(nombre)}</b>:</p>
    <p>Tu código para cambiar la contraseña es:</p>
    <p style="font-size:32px;font-weight:bold;letter-spacing:8px;text-align:center;background:#f5f7fa;border:2px dashed #ffb600;border-radius:10px;padding:12px;margin:16px 0">${esc(codigo)}</p>
    <p>Vence en <b>${minutos} minutos</b>. Escríbelo en la página junto con tu nueva contraseña.</p>
    <p style="color:#53627a;font-size:13px">Si tú no lo pediste, ignora este correo: tu contraseña no cambia.</p>
  </div></div>`;
  return { asunto: "Tu código para cambiar la contraseña · Intramet", texto, html };
}

module.exports = { crearCorreo, correoCodigo };

// Conecta la página con el servidor propio (server.js): inicio de sesión, datos en tiempo real y asistente.
// Ofrece la misma interfaz que usaba la versión de Claude: claude.use("db") y claude.use("sample").
(function () {
  const cache = {};
  const subs = {};
  let ready = false, connected = false;
  const enc = encodeURIComponent;
  const never = new Promise(() => {});

  async function req(method, url, body) {
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401 && !url.endsWith("login")) { location.reload(); return never; }
    if (!r.ok) {
      let message = "Error " + r.status;
      try { message = (await r.json()).message || message; } catch (e) {}
      const err = new Error(message); err.code = r.status; throw err;
    }
    return r.status === 204 ? null : r.json();
  }

  /* ---------- app en el celular ---------- */
  // Con https (o en localhost) la página se puede instalar como aplicación y abre a pantalla completa.
  let promptInstalar = null;
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); promptInstalar = e; });
  if ("serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("sw.js").catch(() => {});
  const app = {
    instalada: () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true,
    puede: () => !!promptInstalar,
    segura: window.isSecureContext,
    instalar: async () => { if (!promptInstalar) return false; promptInstalar.prompt(); const r = await promptInstalar.userChoice; promptInstalar = null; return r.outcome === "accepted"; },
  };

  /* ---------- revisar la contraseña al escribirla ---------- */
  // Cada campo de contraseña recibe un botón con un ojo para ver lo escrito, un aviso si Bloq Mayús está activado
  // y, en "Repite la contraseña", un aviso en vivo de si las dos coinciden. Se aplica solo a todo campo nuevo.
  const OJO = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const OJO_NO = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7c1.8 0 3.4-.5 4.7-1.3M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  function mejorarClave(inp) {
    if (inp.dataset.ojo) return; inp.dataset.ojo = "1";
    const caja = document.createElement("span");
    caja.style.cssText = "position:relative;display:flex;flex-direction:column;gap:4px;text-transform:none;letter-spacing:0";
    inp.parentNode.insertBefore(caja, inp); caja.appendChild(inp);
    inp.style.paddingRight = "44px"; inp.style.width = "100%"; inp.style.boxSizing = "border-box";
    const b = document.createElement("button");
    b.type = "button"; b.innerHTML = OJO; b.title = "Mostrar contraseña"; b.setAttribute("aria-label", "Mostrar contraseña"); b.setAttribute("aria-pressed", "false");
    b.style.cssText = "position:absolute;right:4px;top:4px;height:calc(var(--h,38px) - 8px);width:36px;display:inline-flex;align-items:center;justify-content:center;background:none;border:0;border-radius:6px;cursor:pointer;color:var(--muted,#5b6878);padding:0";
    caja.appendChild(b);
    const ajustar = () => caja.style.setProperty("--h", inp.offsetHeight + "px");
    requestAnimationFrame(ajustar);
    b.onclick = () => {
      const ver = inp.type === "password"; inp.type = ver ? "text" : "password";
      b.innerHTML = ver ? OJO_NO : OJO; const t = ver ? "Ocultar contraseña" : "Mostrar contraseña";
      b.title = t; b.setAttribute("aria-label", t); b.setAttribute("aria-pressed", String(ver)); inp.focus();
    };
    const aviso = document.createElement("span");
    aviso.setAttribute("aria-live", "polite");
    aviso.style.cssText = "font-size:12px;font-weight:600;text-transform:none;letter-spacing:0;min-height:0";
    caja.appendChild(aviso);
    const decir = (txt, color) => { aviso.textContent = txt; aviso.style.color = color; };
    const otra = () => inp.form?.querySelector(inp.name === "clave2" ? "input[name=clave]" : inp.id === "mc-n" ? null : "input[name=clave2]");
    const revisar = e => {
      if (e && e.getModifierState && e.getModifierState("CapsLock")) { decir("⚠ Bloq Mayús está activado", "var(--warn,#8f5500)"); return; }
      if (inp.name === "clave2") {
        const c1 = inp.form?.querySelector("input[name=clave]")?.value || "";
        if (!inp.value) decir("", ""); else if (inp.value === c1) decir("✓ Las contraseñas coinciden", "var(--ok,#1e7d4f)"); else decir("✗ Las contraseñas no coinciden", "var(--bad,#b3261e)");
        return;
      }
      const min = Number(inp.getAttribute("minlength")) || 0;
      if (min && inp.value && inp.value.length < min) decir(`Faltan ${min - inp.value.length} caracteres (mínimo ${min})`, "var(--muted,#5b6878)"); else decir("", "");
      const c2 = otra(); if (c2 && c2.value) c2.dispatchEvent(new Event("input"));
    };
    inp.addEventListener("input", () => revisar());
    inp.addEventListener("keyup", revisar);
    inp.addEventListener("keydown", revisar);
    inp.addEventListener("blur", () => { if (/Bloq/.test(aviso.textContent)) decir("", ""); });
  }
  const mejorarTodo = root => {
    if (root.matches?.("input[type=password]:not([data-ojo])")) mejorarClave(root);
    (root.querySelectorAll ? root : document).querySelectorAll("input[type=password]:not([data-ojo])").forEach(mejorarClave);
  };
  const arrancarOjos = () => { mejorarTodo(document); new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => n.nodeType === 1 && mejorarTodo(n)))).observe(document.body, { childList: true, subtree: true }); };
  if (document.body) arrancarOjos(); else document.addEventListener("DOMContentLoaded", arrancarOjos);

  /* ---------- sesión ---------- */
  // Enlace personal (#inv-código): si no hay sesión, la persona crea su contraseña y queda dentro.
  const inv = (location.hash.match(/^#inv-([a-z0-9]{20,40})$/) || [])[1];
  const sesion = fetch("api/sesion").then(r => r.ok ? r.json() : null).catch(() => null);
  let recien = false;
  try { recien = sessionStorage.getItem("intramet-activado") === "1"; sessionStorage.removeItem("intramet-activado"); } catch (e) {}
  window.INTRAMET_ACCESO = sesion.then(s => {
    if (!s) { inv ? showActivar(inv) : fetch("api/inicio").then(r => r.json()).then(i => { conCorreo = !!i.correo; i.configurar ? showConfigurar() : showLogin(); }).catch(() => showLogin()); return never; }
    if (inv) history.replaceState(null, "", location.pathname + location.search);
    if (s.debeCambiar) showCambiarTemporal(s);
    return Object.assign(s, {
      recienActivado: recien, app,
      enlace: (id, nuevo) => req("POST", `api/usuarios/${enc(id)}/enlace`, { nuevo }),
      miCorreo: (correo, clave) => req("POST", "api/mi-correo", { correo, clave }),
      red: () => req("GET", "api/red"),
      sqlInfo: () => req("GET", "api/sql/info"),
      sqlConsulta: sqlText => req("POST", "api/sql/consulta", { sql: sqlText }),
      cambiarMiClave: (actual, nueva) => req("POST", "api/mi-clave", { actual, nueva }),
      salir: async () => { await fetch("api/logout", { method: "POST" }); location.reload(); },
      crearUsuario: d => req("POST", "api/usuarios", d),
      claveDe: (id, clave) => req("POST", `api/usuarios/${enc(id)}/clave`, { clave }),
      nuevaClave: id => req("POST", `api/usuarios/${enc(id)}/clave`, {}),
      claves: () => req("GET", "api/usuarios-claves"),
      codigoEstado: () => req("GET", "api/codigo-recuperacion"),
      codigoNuevo: () => req("POST", "api/codigo-recuperacion", {}),
    });
  });

  const LBL = "display:flex;flex-direction:column;gap:4px;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted,#5b6878)";
  const INP = "font:15px var(--f-body,sans-serif);padding:10px;border:1px solid var(--line,#cdd5de);border-radius:6px;background:var(--bg,#eef1f4);color:inherit;text-transform:none;letter-spacing:0";
  const campo = (label, attrs) => `<label style="${LBL}">${label}<input ${attrs} required style="${INP}"></label>`;
  function dialogo(titulo, cuerpo, boton, pie, onSubmit) {
    const go = () => {
      const w = document.createElement("div");
      w.setAttribute("role", "dialog"); w.setAttribute("aria-label", titulo);
      w.style.cssText = "position:fixed;inset:0;z-index:100;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--plate,#0b2447)";
      w.innerHTML = `<form style="width:min(380px,100%);background:var(--surface,#fff);color:var(--fg,#1b2430);border-radius:10px;padding:26px 24px;display:flex;flex-direction:column;gap:14px;border-top:5px solid var(--stripe,#f5b800);box-shadow:0 20px 50px rgba(0,0,0,.35)">
        <div><div style="font:700 26px/1 var(--f-display,sans-serif);letter-spacing:.06em;text-transform:uppercase">Intramet</div>
        <div style="font-size:13px;color:var(--muted,#5b6878);margin-top:6px">Operaciones de planta · Calidad y Producción</div></div>
        ${cuerpo}
        <div class="msg" role="alert" style="font-size:13px;color:var(--bad,#b3261e);min-height:1em"></div>
        <button style="font:600 15px var(--f-body,sans-serif);padding:11px;border:0;border-radius:6px;background:var(--btn-bg,#0b2447);color:var(--btn-fg,#fff);cursor:pointer">${boton}</button>
        <div style="font-size:12px;color:var(--muted,#5b6878)">${pie}</div></form>`;
      document.body.appendChild(w);
      const f = w.querySelector("form"), msg = w.querySelector(".msg");
      f.querySelector("input")?.focus();
      f.addEventListener("submit", async e => {
        e.preventDefault(); msg.textContent = "";
        try { await onSubmit(f); } catch (err) { msg.textContent = err.message; }
      });
      return w;
    };
    return document.body ? go() : new Promise(r => document.addEventListener("DOMContentLoaded", () => r(go())));
  }
  const linkSt = "background:none;border:0;padding:0;color:var(--accent,#14427f);font:inherit;font-weight:600;cursor:pointer;text-decoration:underline";
  const cerrar = w => w && w.remove();
  async function showLogin(aviso) {
    const w = await dialogo("Iniciar sesión",
      (aviso ? `<div class="ok" style="font-size:13px;background:#e7f5ec;color:#1e7d4f;border-radius:6px;padding:8px 10px"></div>` : "") +
      campo("Correo electrónico", 'name="usuario" type="text" inputmode="email" autocomplete="username" autocapitalize="none" placeholder="nombre@correo.com"') + campo("Contraseña", 'name="clave" type="password" autocomplete="current-password"') +
      `<div style="text-align:right;margin-top:-6px"><button type="button" class="olv" style="${linkSt};font-size:13px">¿Olvidaste tu contraseña?</button></div>`,
      "Entrar", `¿No tienes cuenta? <button type="button" class="sol" style="${linkSt}">Solicitar acceso</button>`,
      async f => { try { await req("POST", "api/login", { usuario: f.usuario.value, clave: f.clave.value }); location.reload(); } catch (err) { f.clave.select(); throw err; } });
    if (aviso) w.querySelector(".ok").textContent = aviso;
    w.querySelector(".sol").onclick = () => { cerrar(w); showSolicitar(); };
    w.querySelector(".olv").onclick = () => { const c = w.querySelector("input[name=usuario]").value; cerrar(w); conCorreo ? showCodigoCorreo(c) : showOlvide(c); };
  }
  // ¿Olvidaste tu contraseña? Paso 1: escribe tu correo y te llega un código de 6 números.
  let conCorreo = false;
  const piePedirAyuda = `<button type="button" class="vol" style="${linkSt}">← Volver a iniciar sesión</button><br><br><button type="button" class="ayu" style="${linkSt};font-weight:500">¿No te llega el correo? Pedir ayuda al administrador</button>`;
  async function showCodigoCorreo(correo) {
    const w = await dialogo("Cambiar contraseña",
      `<div style="font-size:14px;line-height:1.45">Escribe el correo con el que entras. Te enviaremos un <b>código de 6 números</b> para que crees una <b>contraseña nueva</b>.</div>` +
      campo("Correo electrónico", 'name="correo" type="email" autocomplete="email" autocapitalize="none" placeholder="nombre@correo.com"'),
      "Enviarme el código", piePedirAyuda,
      async f => {
        const r = await req("POST", "api/clave/codigo", { correo: f.correo.value });
        cerrar(w); showCambiarConCodigo(f.correo.value.trim().toLowerCase(), r.minutos || 15);
      });
    if (correo) w.querySelector("input[name=correo]").value = correo;
    w.querySelector(".vol").onclick = () => { cerrar(w); showLogin(); };
    w.querySelector(".ayu").onclick = () => { const c = w.querySelector("input[name=correo]").value; cerrar(w); showOlvide(c); };
  }
  // Paso 2: escribe el código que llegó y tu nueva contraseña; al guardar, entras directo.
  async function showCambiarConCodigo(correo, minutos) {
    const w = await dialogo("Cambiar contraseña",
      `<div style="font-size:14px;line-height:1.45">Si <b class="co"></b> está registrado, te llegó un correo con un <b>código de 6 números</b>. Vence en ${minutos} minutos. <span style="color:var(--muted,#5b6878)">¿No lo ves? Revisa la carpeta <b>Spam</b> o <b>Correo no deseado</b>.</span></div>` +
      campo("Código del correo", 'name="codigo" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="000000" style="font-size:22px;letter-spacing:.4em;text-align:center"') +
      campo("Nueva contraseña (mínimo 6 caracteres)", 'name="clave" type="password" minlength="6" autocomplete="new-password"') + campo("Repite la contraseña", 'name="clave2" type="password" minlength="6" autocomplete="new-password"'),
      "Cambiar contraseña y entrar",
      `<button type="button" class="reenv" style="${linkSt}">Enviarme otro código</button> · <button type="button" class="vol" style="${linkSt}">Volver a iniciar sesión</button><br><br><button type="button" class="ayu" style="${linkSt};font-weight:500">¿No te llega el correo? Pedir ayuda al administrador</button>`,
      async f => {
        if (f.clave.value !== f.clave2.value) throw new Error("Las contraseñas no coinciden.");
        await req("POST", "api/clave/cambiar", { correo, codigo: f.codigo.value, nueva: f.clave.value });
        location.reload();
      });
    w.querySelector(".co").textContent = correo;
    w.querySelector("input[name=codigo]").focus();
    w.querySelector(".vol").onclick = () => { cerrar(w); showLogin(); };
    w.querySelector(".ayu").onclick = () => { cerrar(w); showOlvide(correo); };
    const reenv = w.querySelector(".reenv"), msg = w.querySelector(".msg");
    reenv.onclick = async () => {
      reenv.disabled = true; msg.style.color = ""; msg.textContent = "";
      try { await req("POST", "api/clave/codigo", { correo }); msg.style.color = "var(--ok,#1e7d4f)"; msg.textContent = "Te enviamos un código nuevo. El anterior ya no sirve."; }
      catch (err) { msg.style.color = ""; msg.textContent = err.message; }
      setTimeout(() => { reenv.disabled = false; }, 60000);
    };
  }
  // ¿Olvidaste tu contraseña? El pedido le llega al administrador, que te da una contraseña nueva.
  async function showOlvide(correo) {
    const w = await dialogo("Recuperar contraseña",
      `<div style="font-size:14px;line-height:1.45">Escribe el correo con el que entras. El <b>administrador</b> recibirá tu pedido y te dará una <b>contraseña nueva</b> (en persona o por WhatsApp). Al entrar con ella, crearás la tuya.</div>` +
      campo("Correo electrónico", 'name="correo" type="email" autocomplete="email" autocapitalize="none" placeholder="nombre@correo.com"'),
      "Enviar pedido", `<button type="button" class="vol" style="${linkSt}">← Volver a iniciar sesión</button><br><br><button type="button" class="adm" style="${linkSt};font-weight:500">Soy el administrador: usar mi código de recuperación</button>`,
      async f => {
        await req("POST", "api/olvide", { correo: f.correo.value });
        cerrar(w); showLogin("Pedido enviado. Cuando el administrador te dé tu contraseña nueva, entra con ella y crea la tuya.");
      });
    if (correo) w.querySelector("input[name=correo]").value = correo;
    w.querySelector(".vol").onclick = () => { cerrar(w); showLogin(); };
    w.querySelector(".adm").onclick = () => { const c = w.querySelector("input[name=correo]").value; cerrar(w); showRecuperarAdmin(c); };
  }
  // El administrador no tiene a quién pedirle la contraseña: usa el código de recuperación que guardó.
  async function showRecuperarAdmin(correo) {
    const w = await dialogo("Recuperar acceso de administrador",
      `<div style="font-size:14px;line-height:1.45">Usa el <b>código de recuperación</b> que generaste en <i>Usuarios → Código de recuperación</i> (tiene la forma <b>XXXX-XXXX-XXXX</b>). Sirve una sola vez.</div>` +
      campo("Tu correo de administrador", 'name="correo" type="email" autocomplete="username" autocapitalize="none"') +
      campo("Código de recuperación", 'name="codigo" autocomplete="off" autocapitalize="characters" placeholder="XXXX-XXXX-XXXX" style="text-transform:uppercase;letter-spacing:.08em"') +
      campo("Nueva contraseña (mínimo 8 caracteres)", 'name="clave" type="password" minlength="8" autocomplete="new-password"') + campo("Repite la contraseña", 'name="clave2" type="password" minlength="8" autocomplete="new-password"'),
      "Cambiar contraseña y entrar", `<button type="button" class="vol" style="${linkSt}">← Volver a iniciar sesión</button>`,
      async f => {
        if (f.clave.value !== f.clave2.value) throw new Error("Las contraseñas no coinciden.");
        await req("POST", "api/recuperar-admin", { correo: f.correo.value, codigo: f.codigo.value, nueva: f.clave.value });
        location.reload();
      });
    if (correo) w.querySelector("input[name=correo]").value = correo;
    w.querySelector(".vol").onclick = () => { cerrar(w); showLogin(); };
  }
  // Entró con una contraseña que le dio el administrador: debe crear la suya antes de seguir.
  async function showCambiarTemporal(s) {
    const w = await dialogo("Crea tu contraseña",
      `<div style="font-size:14px;line-height:1.45">Hola <b class="nm"></b>. Entraste con una contraseña que te dio el administrador. <b>Crea ahora la tuya</b>: solo tú la conocerás.</div>` +
      campo("Tu nueva contraseña", 'name="clave" type="password" minlength="6" autocomplete="new-password"') + campo("Repite la contraseña", 'name="clave2" type="password" minlength="6" autocomplete="new-password"'),
      "Guardar mi contraseña", "Mínimo 6 caracteres. No la compartas con nadie.",
      async f => {
        if (f.clave.value !== f.clave2.value) throw new Error("Las contraseñas no coinciden.");
        await req("POST", "api/mi-clave", { nueva: f.clave.value });
        s.debeCambiar = false; cerrar(w);
      });
    w.querySelector(".nm").textContent = s.nombre || "";
  }
  async function showSolicitar() {
    const w = await dialogo("Solicitar acceso",
      `<div style="font-size:14px;line-height:1.45">Regístrate con tu correo. El administrador revisará tu solicitud y te dará los permisos de tu área.</div>` +
      campo("Nombre y apellido", 'name="nombre" autocomplete="name" maxlength="80"') + campo("Correo electrónico", 'name="correo" type="email" autocomplete="email" autocapitalize="none"') +
      `<label style="${LBL}">Cargo o área<input name="cargo" maxlength="80" placeholder="Ej.: Inspector de calidad" style="${INP}"></label>` +
      campo("Contraseña", 'name="clave" type="password" minlength="6" autocomplete="new-password"') + campo("Repite la contraseña", 'name="clave2" type="password" minlength="6" autocomplete="new-password"'),
      "Enviar solicitud", `¿Ya tienes cuenta? <button type="button" class="vol" style="${linkSt}">Iniciar sesión</button>`,
      async f => {
        if (f.clave.value !== f.clave2.value) throw new Error("Las contraseñas no coinciden.");
        await req("POST", "api/solicitar", { nombre: f.nombre.value, correo: f.correo.value, cargo: f.cargo.value, clave: f.clave.value });
        cerrar(w); showLogin("Solicitud enviada. Podrás entrar con tu correo y contraseña cuando el administrador la apruebe.");
      });
    w.querySelector(".vol").onclick = () => { cerrar(w); showLogin(); };
  }
  async function showConfigurar() {
    await dialogo("Crear administrador",
      `<div style="font-size:14px;line-height:1.45"><b>Primera vez:</b> crea la cuenta de administrador. Entrarás con este correo y esta contraseña, y desde la pestaña Usuarios darás acceso al resto del personal.</div>` +
      campo("Tu nombre", 'name="nombre" autocomplete="name" maxlength="80"') + campo("Tu correo electrónico", 'name="correo" type="email" autocomplete="email" autocapitalize="none"') +
      campo("Contraseña (mínimo 8 caracteres)", 'name="clave" type="password" minlength="8" autocomplete="new-password"') + campo("Repite la contraseña", 'name="clave2" type="password" minlength="8" autocomplete="new-password"'),
      "Crear y entrar", "Hazlo apenas instales la aplicación: el primero que abra la página crea el administrador.",
      async f => {
        if (f.clave.value !== f.clave2.value) throw new Error("Las contraseñas no coinciden.");
        await req("POST", "api/configurar", { nombre: f.nombre.value, correo: f.correo.value, clave: f.clave.value }); location.reload();
      });
  }
  async function showActivar(token) {
    let p;
    try { p = await req("GET", `api/invitacion/${token}`); }
    catch (err) {
      const w = await dialogo("Enlace no válido", `<p style="margin:0;font-size:14px"></p>`, "Ir a iniciar sesión", "", async () => { history.replaceState(null, "", location.pathname); location.reload(); });
      w.querySelector("p").textContent = err.message; return;
    }
    const w = await dialogo("Activa tu cuenta",
      `<div style="font-size:14px;line-height:1.45">Hola <b class="nm"></b>. Crea tu contraseña para entrar. Desde ahora entrarás con tu correo <b class="co"></b>.<div class="rl" style="font-size:12px;color:var(--muted,#5b6878);margin-top:4px"></div></div>` +
      campo("Nueva contraseña", 'name="clave" type="password" minlength="6" autocomplete="new-password"') + campo("Repite la contraseña", 'name="clave2" type="password" minlength="6" autocomplete="new-password"'),
      "Activar mi acceso", "Mínimo 6 caracteres. No la compartas con nadie.",
      async f => {
        if (f.clave.value !== f.clave2.value) throw new Error("Las contraseñas no coinciden.");
        await req("POST", `api/invitacion/${token}`, { clave: f.clave.value });
        try { sessionStorage.setItem("intramet-activado", "1"); } catch (e) {}
        history.replaceState(null, "", location.pathname); location.reload();
      });
    w.querySelector(".nm").textContent = p.nombre;
    w.querySelector(".co").textContent = p.correo;
    w.querySelector(".rl").textContent = `Perfil: ${p.rol}${p.cargo ? " · " + p.cargo : ""}`;
    w.querySelector("input[name=clave]").focus();
  }

  /* ---------- datos en tiempo real ---------- */
  function snapshotOf(col) {
    const meta = { fromCache: false, hasPendingWrites: false };
    const docs = Object.entries(cache[col] || {}).map(([id, d]) => ({ id, exists: true, data: () => d, metadata: meta }));
    return { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: meta };
  }
  function emit(col) {
    (subs[col] || []).forEach(s => { try { s.next(snapshotOf(col)); } catch (e) { console.error(e); } });
  }
  // Al abrir la página se cargan todos los datos (api/datos). Después se pregunta cada pocos segundos
  // qué cambió (api/cambios), y también al volver a la pestaña y justo después de cada cambio propio.
  // Así funciona igual en esta PC y en la nube (Vercel), donde no se puede dejar una conexión abierta.
  let version = 0, intervalo = 15000, revisando = false, otraVez = false, timer = null;
  async function cargarTodo() {
    const d = await req("GET", "api/datos");
    Object.keys(cache).forEach(k => delete cache[k]);
    Object.assign(cache, d.datos);
    version = d.v; intervalo = d.intervalo || intervalo; ready = true;
    Object.keys(subs).forEach(emit);
  }
  async function revisar() {
    if (!ready) return;
    if (revisando) { otraVez = true; return; }
    revisando = true;
    try {
      const r = await req("GET", "api/cambios?desde=" + version);
      if (r.recargar) await cargarTodo();
      else {
        const cols = new Set();
        (r.cambios || []).forEach(({ col, id, data }) => { cache[col] = cache[col] || {}; if (data === null) delete cache[col][id]; else cache[col][id] = data; cols.add(col); });
        version = r.v; cols.forEach(emit);
      }
    } catch (e) { /* sin conexión: se vuelve a intentar en la próxima revisión */ }
    revisando = false;
    if (otraVez) { otraVez = false; revisar(); }
  }
  function programar() { clearTimeout(timer); timer = setTimeout(async () => { if (!document.hidden) await revisar(); programar(); }, intervalo); }
  function connect() {
    if (connected) return;
    connected = true;
    const intentar = n => cargarTodo().then(programar).catch(err => {
      if (n < 3) return setTimeout(() => intentar(n + 1), 2000 * (n + 1));
      Object.values(subs).flat().forEach(s => { try { s.error && s.error(err); } catch (e) {} });
    });
    intentar(0);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) revisar(); });
    window.addEventListener("focus", () => revisar());
    window.addEventListener("online", () => revisar());
  }
  // Tras guardar, se piden los cambios al instante para que la pantalla se actualice sin esperar.
  const yRevisar = p => p.then(r => { revisar(); return r; });

  const db = {
    collection(col) {
      return {
        path: col,
        onSnapshot(next, error) {
          const s = { next, error };
          (subs[col] = subs[col] || []).push(s);
          if (ready) setTimeout(() => next(snapshotOf(col)));
          return () => { subs[col] = subs[col].filter(x => x !== s); };
        },
        doc(id) {
          const base = `api/db/${enc(col)}/${enc(id)}`;
          return {
            id, path: col + "/" + id,
            set: d => yRevisar(req("PUT", base, d)).then(() => {}),
            update: d => yRevisar(req("PATCH", base, d)).then(() => {}),
            delete: () => yRevisar(req("DELETE", base)).then(() => {}),
            get: async () => { const d = cache[col]?.[id]; return { id, exists: !!d, data: () => d }; },
          };
        },
        add: async d => { const r = await yRevisar(req("POST", `api/db/${enc(col)}`, d)); return db.collection(col).doc(r.id); },
        get: async () => snapshotOf(col),
      };
    },
    doc(p) { const [col, id] = p.split("/"); return db.collection(col).doc(id); },
  };

  async function sample(input, opts = {}) {
    const messages = typeof input === "string" ? [{ role: "user", content: input }] : input;
    let r;
    try {
      r = await fetch("api/asistente", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages }), signal: opts.signal,
      });
    } catch (e) {
      throw { code: e.name === "AbortError" ? "cancelled" : "connection_error", message: e.message };
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw { code: j.code || "error", message: j.message || "Error " + r.status };
    if (opts.onText) opts.onText({ text: j.text, delta: j.text });
    return { text: j.text, truncated: !!j.truncated };
  }
  // Este servidor no ejecuta herramientas de la página: el asistente solo responde.
  sample.limits = async () => ({ tools: false, images: false });

  window.claude = {
    use(name) {
      if (name === "db") return sesion.then(s => s ? (connect(), db) : never);
      if (name === "sample") {
        return sesion.then(s => s ? fetch("api/asistente/estado").then(r => r.json()).then(j => (j.disponible ? sample : null)).catch(() => null) : never);
      }
      return Promise.resolve(null);
    },
  };
})();

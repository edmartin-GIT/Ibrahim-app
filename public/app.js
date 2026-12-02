(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  // Crea un elemento; los textos siempre se insertan con textContent (nunca innerHTML).
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') el.className = attrs[k];
        else if (k === 'text') el.textContent = attrs[k];
        else if (attrs[k] === true) el.setAttribute(k, '');
        else if (attrs[k] !== false && attrs[k] != null) el.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null) continue;
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return el;
  }
  function vaciar(el) { while (el.firstChild) el.removeChild(el.firstChild); }

  function setMsg(el, texto, tipo) {
    vaciar(el);
    el.className = 'msg' + (texto && tipo ? ' msg--' + tipo : '');
    if (texto) el.textContent = texto;
  }
  function setMsgLista(el, titulo, items) {
    vaciar(el);
    el.className = 'msg msg--ok';
    el.appendChild(h('p', { class: 'msg__t', text: titulo }));
    var ul = h('ul');
    items.forEach(function (t) { ul.appendChild(h('li', { text: t })); });
    el.appendChild(ul);
  }

  async function api(ruta, opts) {
    opts = opts || {};
    var init = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
    if (opts.body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
    var res;
    try { res = await fetch(ruta, init); } catch (e) { return { ok: false, status: 0, data: { error: 'No hay conexión con el servidor.' } }; }
    var data = null;
    try { data = await res.json(); } catch (e) { /* sin cuerpo */ }
    return { ok: res.ok, status: res.status, data: data || {} };
  }
  var errTxt = function (r, def) { return (r && r.data && r.data.error) || def; };

  var estado = { evento: null, registros: [], turnos: [], tab: 'inscritos', busqueda: '' };

  /* ---------- Pie de página y año ---------- */
  var anio = String(new Date().getFullYear());
  Array.prototype.forEach.call(document.querySelectorAll('.cl-year'), function (el) { el.textContent = anio; });


  /* ---------- Teléfono: máscara (999)-999-9999 ---------- */
  function formatoTel(d) {
    if (!d) return '';
    if (d.length <= 3) return '(' + d;
    if (d.length <= 6) return '(' + d.slice(0, 3) + ')-' + d.slice(3);
    return '(' + d.slice(0, 3) + ')-' + d.slice(3, 6) + '-' + d.slice(6);
  }
  // Devuelve {d, rechazado}: solo dígitos, sin 0/1 inicial, máximo 10.
  function limpiarTel(crudo, pegado) {
    var d = String(crudo).replace(/\D/g, '');
    if (pegado && d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
    var rechazado = false;
    while (d.length && (d.charAt(0) === '0' || d.charAt(0) === '1')) { d = d.slice(1); rechazado = true; }
    return { d: d.slice(0, 10), rechazado: rechazado };
  }
  var HINT_TEL = 'El número no puede empezar con 0 ni 1.';
  function posicionTrasDigitos(valor, n) {
    if (n <= 0) return 0;
    var cuenta = 0;
    for (var i = 0; i < valor.length; i++) {
      if (/\d/.test(valor.charAt(i))) { cuenta++; if (cuenta === n) return i + 1; }
    }
    return valor.length;
  }
  function mascaraTelefono(input, hintEl, alCambiar) {
    function aplicar(digitos, rechazado) {
      input.value = formatoTel(digitos);
      setMsg(hintEl, rechazado ? HINT_TEL : '', rechazado ? 'error' : null);
      if (alCambiar) alCambiar();
    }
    input.addEventListener('input', function () {
      var enFinal = input.selectionStart == null || input.selectionStart >= input.value.length;
      var nAntes = input.value.slice(0, input.selectionStart == null ? input.value.length : input.selectionStart).replace(/\D/g, '').length;
      var total = input.value.replace(/\D/g, '').length;
      var r = limpiarTel(input.value, false);
      var quitados = r.rechazado ? Math.max(0, total - r.d.length) : 0;
      aplicar(r.d, r.rechazado);
      if (!enFinal) {
        var pos = posicionTrasDigitos(input.value, Math.max(0, nAntes - quitados));
        try { input.setSelectionRange(pos, pos); } catch (e) { /* ignorar */ }
      }
    });
    input.addEventListener('paste', function (e) {
      var cd = e.clipboardData || window.clipboardData;
      if (!cd) return;
      e.preventDefault();
      var pegadoD = String(cd.getData('text')).replace(/\D/g, '');
      if (pegadoD.length === 11 && pegadoD.charAt(0) === '1') pegadoD = pegadoD.slice(1);
      var ini = input.selectionStart == null ? input.value.length : input.selectionStart;
      var fin = input.selectionEnd == null ? input.value.length : input.selectionEnd;
      var previo = input.value.slice(0, ini).replace(/\D/g, '');
      var resto = input.value.slice(fin).replace(/\D/g, '');
      var r = limpiarTel(previo + pegadoD + resto, false);
      aplicar(r.d, r.rechazado);
    });
  }
  // true si el valor tiene 10 dígitos y el primero es 2-9.
  function telValido(valor) {
    return /^[2-9]\d{9}$/.test(String(valor).replace(/\D/g, ''));
  }

  /* ---------- Estado "sin guardar" ---------- */
  var sucio = false;
  function actualizarSucio() {
    sucio = !!($('nombre').value.trim() || $('apellido').value.trim() || $('telefono').value.trim() ||
      document.querySelector('#turnos input:checked') || generoElegido());
    actualizarFab();
  }
  window.addEventListener('beforeunload', function (e) {
    if (!sucio) return;
    e.preventDefault();
    e.returnValue = '';
  });
  function confirmarSalida() {
    return !sucio || window.confirm('Aún no te has registrado. ¿Seguro que quieres salir sin guardar?');
  }

  /* ---------- Botón flotante ---------- */
  var enviando = false;
  function actualizarFab() {
    if (enviando) return;
    var n = document.querySelectorAll('#turnos input:checked').length;
    $('fab-texto').textContent = n ? 'Registrarme (' + n + ')' : 'Registrarme';
    var m = $('msg-registro');
    if (n && m.textContent === 'Elige al menos un turno.' && m.classList.contains('msg--error')) setMsg(m, '');
  }
  ['nombre', 'apellido'].forEach(function (id) { $(id).addEventListener('input', actualizarSucio); });
  function generoElegido() {
    var g = document.querySelector('#form-registro input[name="genero"]:checked');
    return g ? g.value : '';
  }
  Array.prototype.forEach.call(document.querySelectorAll('#form-registro input[name="genero"]'), function (i) {
    i.addEventListener('change', function () {
      setMsg($('msg-genero'), '');
      document.querySelector('#form-registro .genero').classList.remove('genero--error');
      actualizarSucio();
    });
  });
  mascaraTelefono($('telefono'), $('msg-telefono'), actualizarSucio);
  mascaraTelefono($('reg-telefono'), $('msg-reg-telefono'), null);
  mascaraTelefono($('wa-tel'), $('msg-wa-tel'), null);
  $('turnos').addEventListener('change', actualizarSucio);

  /* ---------- Vista pública ---------- */
  function pintarEvento(ev) {
    $('ev-org').textContent = ev.organizacion;
    $('ev-org').hidden = !ev.organizacion;
    $('ev-titulo').textContent = ev.titulo;
    document.title = [ev.titulo, ev.subtitulo[0]].filter(Boolean).join(' · ');
    var sub = $('ev-subtitulo');
    vaciar(sub);
    ev.subtitulo.forEach(function (l) { sub.appendChild(h('p', { text: l })); });

    var pie = $('pie-evento');
    vaciar(pie);
    var partes = [ev.organizacion, ev.fechas_texto].filter(Boolean);
    partes.forEach(function (p) { pie.appendChild(document.createTextNode(p + ' · ')); });  // sin organización, no queda separador huérfano
    pie.appendChild(h('a', { href: '#admin', id: 'link-admin', text: 'Administrador' }));
    $('link-admin').addEventListener('click', function (e) { e.preventDefault(); if (!confirmarSalida()) return; abrirAdmin(); });

    var cont = $('turnos');
    vaciar(cont);
    if (!ev.dias.length) { cont.appendChild(h('p', { class: 'ayuda', text: 'Aún no hay turnos disponibles.' })); return; }
    ev.dias.forEach(function (d) {
      var grupo = h('div', { class: 'dia' }, h('h3', { class: 'dia__t', text: d.fecha_texto }));
      d.turnos.forEach(function (t) {
        var lleno = t.disponibles <= 0;
        var id = 'turno-' + t.id;
        var input = h('input', { type: 'checkbox', id: id, name: 'turnos', value: String(t.id), disabled: lleno });
        var pill = h('span', { class: 'pill' + (lleno ? ' pill--lleno' : ''), text: lleno ? 'Completo' : t.disponibles + ' de ' + t.cupo + ' lugares' });
        var fila = h('label', { class: 'turno' + (lleno ? ' turno--lleno' : ''), for: id },
          input,
          h('span', { class: 'turno__box' },
            h('span', { class: 'turno__info' },
              h('span', { class: 'turno__nombre', text: t.nombre }),
              h('span', { class: 'turno__hora', text: t.horario })),
            pill));
        grupo.appendChild(fila);
      });
      cont.appendChild(grupo);
    });
  }

  async function cargarEvento() {
    var r = await api('/api/evento');
    if (!r.ok) { setMsg($('msg-registro'), errTxt(r, 'No se pudo cargar el evento.'), 'error'); return; }
    estado.evento = r.data;
    // Conserva la selección al refrescar.
    var marcados = {};
    Array.prototype.forEach.call(document.querySelectorAll('#turnos input:checked'), function (i) { marcados[i.value] = true; });
    pintarEvento(r.data);
    Array.prototype.forEach.call(document.querySelectorAll('#turnos input'), function (i) { if (marcados[i.value] && !i.disabled) i.checked = true; });
    actualizarSucio();
  }

  $('form-registro').addEventListener('submit', async function (e) {
    e.preventDefault();
    var msg = $('msg-registro');
    var nombre = $('nombre').value.trim(), apellido = $('apellido').value.trim(), telefono = $('telefono').value.trim();
    var ids = Array.prototype.map.call(document.querySelectorAll('#turnos input:checked'), function (i) { return Number(i.value); });
    if (!ids.length) {
      setMsg(msg, 'Elige al menos un turno.', 'error');
      $('turnos').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (!nombre || !apellido) { setMsg(msg, 'Escribe tu nombre y apellido.', 'error'); return; }
    if (!telValido(telefono)) {
      setMsg(msg, '');
      setMsg($('msg-telefono'), 'Escribe un número de 10 dígitos, ej. (305)-555-0123.', 'error');
      $('telefono').focus();
      return;
    }
    setMsg($('msg-telefono'), '');
    var genero = generoElegido();
    if (!genero) {
      setMsg(msg, '');
      setMsg($('msg-genero'), 'Elige Masculino o Femenino.', 'error');
      var gf = document.querySelector('#form-registro .genero');
      gf.classList.add('genero--error');
      gf.querySelector('input').focus();
      return;
    }
    var btn = $('btn-registrar');
    enviando = true;
    btn.disabled = true;
    $('fab-texto').textContent = 'Enviando…';
    var r = await api('/api/registros', { method: 'POST', body: { nombre: nombre, apellido: apellido, telefono: telefono, genero: genero, turnos: ids, whatsapp: $('whatsapp-optin').checked } });
    enviando = false;
    btn.disabled = false;
    if (r.ok) {
      setMsgLista(msg, 'Listo, ' + nombre + '. Quedaste registrado en:', r.data.registrados.map(function (t) { return t.fecha_texto + ' · ' + t.nombre + ' · ' + t.horario; }));
      $('form-registro').reset(); // la casilla de WhatsApp vuelve a quedar marcada por defecto
      sucio = false;
    } else {
      setMsg(msg, errTxt(r, 'No se pudo completar el registro.'), 'error');
    }
    await cargarEvento();
    actualizarSucio();
    msg.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  /* ---------- Navegación público / admin ---------- */
  function mostrarVista(admin) {
    $('vista-publica').hidden = admin;
    $('vista-admin').hidden = !admin;
    window.scrollTo(0, 0);
  }
  function mostrarSeccionAdmin(cual) {
    ['admin-login', 'admin-cambio', 'admin-panel'].forEach(function (id) { $(id).hidden = id !== cual; });
  }

  async function abrirAdmin() {
    mostrarVista(true);
    var r = await api('/api/admin/me');
    if (r.data.admin && r.data.debeCambiar) { mostrarSeccionAdmin('admin-cambio'); $('cambio-actual').focus(); }
    else if (r.data.admin) { mostrarSeccionAdmin('admin-panel'); await cargarAdmin(); }
    else { mostrarSeccionAdmin('admin-login'); $('login-clave').focus(); }
  }
  function cerrarAdmin() {
    mostrarVista(false);
    cargarEvento();
  }

  $('login-volver').addEventListener('click', cerrarAdmin);
  $('cambio-salir').addEventListener('click', async function () { await api('/api/admin/logout', { method: 'POST' }); cerrarAdmin(); });
  $('btn-logout').addEventListener('click', async function () { await api('/api/admin/logout', { method: 'POST' }); cerrarAdmin(); });

  $('form-login').addEventListener('submit', async function (e) {
    e.preventDefault();
    var r = await api('/api/admin/login', { method: 'POST', body: { password: $('login-clave').value } });
    $('login-clave').value = '';
    if (!r.ok) { setMsg($('msg-login'), errTxt(r, 'No se pudo iniciar sesión.'), 'error'); return; }
    setMsg($('msg-login'), '');
    abrirAdmin();
  });

  $('form-cambio').addEventListener('submit', async function (e) {
    e.preventDefault();
    var msg = $('msg-cambio');
    var nueva = $('cambio-nueva').value;
    if (nueva !== $('cambio-repetir').value) { setMsg(msg, 'Las claves nuevas no coinciden.', 'error'); return; }
    var r = await api('/api/admin/password', { method: 'POST', body: { actual: $('cambio-actual').value, nueva: nueva } });
    if (!r.ok) { setMsg(msg, errTxt(r, 'No se pudo cambiar la clave.'), 'error'); return; }
    $('form-cambio').reset();
    setMsg(msg, '');
    abrirAdmin();
  });

  /* ---------- Panel: pestañas ---------- */
  function activarTab(nombre) {
    estado.tab = nombre;
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      var sel = b.getAttribute('data-tab') === nombre;
      b.setAttribute('aria-selected', sel ? 'true' : 'false');
      b.tabIndex = sel ? 0 : -1;
    });
    ['inscritos', 'turnos', 'evento'].forEach(function (t) { $('panel-' + t).hidden = t !== nombre; });
  }
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
    b.addEventListener('click', function () { activarTab(b.getAttribute('data-tab')); });
    b.addEventListener('keydown', function (e) {
      var tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
      var i = tabs.indexOf(b), n = null;
      if (e.key === 'ArrowRight') n = tabs[(i + 1) % tabs.length];
      else if (e.key === 'ArrowLeft') n = tabs[(i + tabs.length - 1) % tabs.length];
      if (n) { e.preventDefault(); activarTab(n.getAttribute('data-tab')); n.focus(); }
    });
  });

  // Respuestas 401/403 del panel: volver al login / cambio de clave.
  function sesionCaducada(r) {
    if (r.status === 401) { mostrarSeccionAdmin('admin-login'); setMsg($('msg-login'), 'Tu sesión terminó. Entra de nuevo.', 'error'); return true; }
    if (r.status === 403 && r.data.motivo === 'debe_cambiar') { mostrarSeccionAdmin('admin-cambio'); return true; }
    return false;
  }

  async function cargarAdmin() {
    var a = await api('/api/admin/registros');
    if (sesionCaducada(a)) return;
    var b = await api('/api/admin/turnos');
    if (sesionCaducada(b)) return;
    estado.registros = a.data.registros || [];
    estado.turnos = b.data.turnos || [];
    if (estado.evento) pintarFormEvento(estado.evento);
    else { var ev = await api('/api/evento'); if (ev.ok) { estado.evento = ev.data; pintarFormEvento(ev.data); } }
    pintarInscritos();
    pintarTurnos();
    llenarSelectTurnos();
    cargarEstadoWA();
  }

  /* ---------- WhatsApp (admin) ---------- */
  async function cargarEstadoWA() {
    var r = await api('/api/admin/whatsapp/estado');
    var el = $('wa-estado');
    if (!r.ok) { el.textContent = errTxt(r, 'No se pudo leer el estado de WhatsApp.'); return; }
    var d = r.data;
    el.textContent = (d.activo ? 'Activo' : 'Desactivado (falta KAPSO_API_KEY)') + ' · Plantilla: ' + d.plantilla +
      ' · Pendientes: ' + d.pendientes + ' · Enviados: ' + d.enviados + ' · Errores: ' + d.errores;
    $('wa-enviar').disabled = !d.activo;
  }
  $('form-wa-prueba').addEventListener('submit', async function (e) {
    e.preventDefault();
    var msg = $('msg-wa');
    var tel = $('wa-tel').value.trim();
    if (!telValido(tel)) { setMsg(msg, 'Escribe un número de 10 dígitos, ej. (305)-555-0123.', 'error'); return; }
    if (!window.confirm('¿Enviar un mensaje de prueba por WhatsApp a ' + tel + '?')) return;
    var btn = $('wa-enviar');
    btn.disabled = true;
    var r = await api('/api/admin/whatsapp/prueba', { method: 'POST', body: { telefono: tel } });
    btn.disabled = false;
    if (sesionCaducada(r)) return;
    setMsg(msg, r.ok ? 'Mensaje de prueba enviado.' : errTxt(r, 'No se pudo enviar la prueba.'), r.ok ? 'ok' : 'error');
    cargarEstadoWA();
  });

  /* ---------- Inscritos ---------- */
  function norm(s) { return String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }

  function badgeWA(r) {
    var txt = 'No', titulo = 'No aceptó recordatorios por WhatsApp', clase = 'badge-wa';
    if (r.whatsapp) {
      var e = r.recordatorio || 'pendiente';
      txt = { pendiente: 'Pendiente', enviando: 'Enviando', enviado: 'Enviado', error: 'Error' }[e] || e;
      clase += ' badge-wa--' + e;
      if (e === 'enviado') titulo = 'Enviado el ' + (r.recordatorio_enviado_en ? new Date(r.recordatorio_enviado_en).toLocaleString('es-US') : '');
      else if (e === 'error') titulo = r.recordatorio_error || 'Error al enviar';
      else if (e === 'enviando') titulo = 'Envío en curso';
      else titulo = 'Se enviará 24 horas antes del turno';
    }
    return h('span', { class: clase, title: titulo, text: 'WhatsApp: ' + txt });
  }

  var GENEROS = { M: 'Masculino', F: 'Femenino' };
  function selectorGenero(r) {
    var nom = r.nombre + ' ' + r.apellido;
    var grupo = h('span', { class: 'gsel' + (r.genero ? '' : ' gsel--vacio'), role: 'group', 'aria-label': 'Género de ' + nom, title: r.genero ? GENEROS[r.genero] : 'Género sin indicar: haz clic para asignarlo' });
    ['M', 'F'].forEach(function (g) {
      grupo.appendChild(h('button', { type: 'button', 'data-genero': g, 'data-id': String(r.id), 'aria-pressed': r.genero === g ? 'true' : 'false', 'aria-label': GENEROS[g] + ' (' + nom + ')', text: g === 'M' ? 'Masc.' : 'Fem.' }));
    });
    return grupo;
  }

  function pintarInscritos() {
    var cont = $('lista-inscritos');
    vaciar(cont);
    var q = norm(estado.busqueda.trim());
    var qDig = estado.busqueda.replace(/\D/g, '');
    var coincide = function (r) {
      if (!q) return true;
      return norm(r.nombre + ' ' + r.apellido).indexOf(q) >= 0 || (qDig && r.telefono.replace(/\D/g, '').indexOf(qDig) >= 0);
    };
    var total = 0;
    var dia = null;
    var vistos = {}, cuenta = { M: 0, F: 0, x: 0 };
    estado.registros.forEach(function (r) {
      var k = r.telefono.replace(/\D/g, '');
      if (vistos[k]) return;
      vistos[k] = true;
      cuenta[r.genero || 'x']++;
    });
    if (estado.registros.length) {
      cont.appendChild(h('p', { class: 'resumen-genero', text: 'Personas: ' + cuenta.M + ' masculino · ' + cuenta.F + ' femenino' + (cuenta.x ? ' · ' + cuenta.x + ' sin indicar' : '') }));
    }
    estado.turnos.forEach(function (t) {
      var regs = estado.registros.filter(function (r) { return r.turno_id === t.id; });
      var vis = regs.filter(coincide);
      if (q && !vis.length) return;
      if (!dia || dia.fecha !== t.fecha) {
        dia = { fecha: t.fecha };
        cont.appendChild(h('h3', { class: 'dia__t', text: t.fecha_texto }));
      }
      total += vis.length;
      var sobre = t.ocupados > t.cupo;
      var cab = h('div', { class: 'grupo__cab' },
        h('span', { class: 'grupo__n', text: t.nombre + ' · ' + t.horario }),
        h('span', { class: 'pill' + (t.ocupados >= t.cupo ? ' pill--lleno' : ''), text: t.ocupados + '/' + t.cupo + (sobre ? ' (excedido)' : '') }));
      var grupo = h('section', { class: 'grupo' }, cab);
      if (!vis.length) {
        grupo.appendChild(h('p', { class: 'ayuda', text: 'Sin inscritos.' }));
      } else {
        var tbody = h('tbody');
        vis.forEach(function (r) {
          tbody.appendChild(h('tr', null,
            h('td', null, h('span', { class: 'persona', text: r.nombre + ' ' + r.apellido }), h('span', { class: 'tel', text: r.telefono }), badgeWA(r), selectorGenero(r)),
            h('td', { class: 'acc' },
              r.whatsapp ? h('button', { class: 'btn btn--sec btn--mini', type: 'button', 'data-recordar': String(r.id), 'aria-label': 'Enviar recordatorio de WhatsApp a ' + r.nombre + ' ' + r.apellido, text: 'Enviar recordatorio' }) : null,
              h('button', { class: 'btn btn--sec btn--mini', type: 'button', 'data-editar': String(r.id), 'aria-label': 'Editar a ' + r.nombre + ' ' + r.apellido, text: 'Editar' }),
              h('button', { class: 'btn btn--peligro btn--mini', type: 'button', 'data-borrar': String(r.id), 'aria-label': 'Eliminar a ' + r.nombre + ' ' + r.apellido, text: 'Eliminar' }))));
        });
        grupo.appendChild(h('table', { class: 'tabla' },
          h('thead', null, h('tr', null, h('th', { scope: 'col', text: 'Persona' }), h('th', { scope: 'col', class: 'acc', text: 'Acciones' }))),
          tbody));
      }
      cont.appendChild(grupo);
    });
    if (!estado.turnos.length) cont.appendChild(h('p', { class: 'ayuda', text: 'No hay turnos. Crea uno en la pestaña Turnos.' }));
    else if (q && !total) cont.appendChild(h('p', { class: 'ayuda', text: 'Sin resultados para esa búsqueda.' }));
  }

  $('buscar').addEventListener('input', function (e) { estado.busqueda = e.target.value; pintarInscritos(); });

  $('lista-inscritos').addEventListener('click', async function (e) {
    var btn = e.target.closest('button');
    if (!btn) return;
    var idEd = btn.getAttribute('data-editar'), idBo = btn.getAttribute('data-borrar'), idRe = btn.getAttribute('data-recordar');
    var gen = btn.getAttribute('data-genero');
    if (gen) {
      var idG = btn.getAttribute('data-id');
      var rg = estado.registros.filter(function (x) { return String(x.id) === idG; })[0];
      if (!rg) return;
      var nuevo = rg.genero === gen ? '' : gen; // clic en el ya marcado lo quita
      Array.prototype.forEach.call(btn.parentNode.querySelectorAll('button'), function (b) { b.disabled = true; });
      var rq = await api('/api/admin/registros/' + idG + '/genero', { method: 'PUT', body: { genero: nuevo } });
      if (sesionCaducada(rq)) return;
      if (!rq.ok) {
        setMsg($('msg-admin'), errTxt(rq, 'No se pudo cambiar el género.'), 'error');
        Array.prototype.forEach.call(btn.parentNode.querySelectorAll('button'), function (b) { b.disabled = false; });
        return;
      }
      var dig = rg.telefono.replace(/\D/g, '');
      estado.registros.forEach(function (x) { if (x.telefono.replace(/\D/g, '') === dig) x.genero = nuevo || null; });
      setMsg($('msg-admin'), nuevo ? rg.nombre + ' ' + rg.apellido + ': ' + GENEROS[nuevo] + '.' : 'Género de ' + rg.nombre + ' ' + rg.apellido + ' sin indicar.', 'ok');
      pintarInscritos();
      return;
    }
    if (idRe) {
      var rr = estado.registros.filter(function (x) { return String(x.id) === idRe; })[0];
      if (!rr || !window.confirm('¿Enviar ahora el recordatorio de WhatsApp a ' + rr.nombre + ' ' + rr.apellido + ' (' + rr.telefono + ')?')) return;
      btn.disabled = true;
      var rs = await api('/api/admin/registros/' + idRe + '/recordatorio', { method: 'POST' });
      if (sesionCaducada(rs)) return;
      setMsg($('msg-admin'), rs.ok ? 'Recordatorio enviado a ' + rr.nombre + '.' : errTxt(rs, 'No se pudo enviar el recordatorio.'), rs.ok ? 'ok' : 'error');
      await cargarAdmin();
      return;
    }
    if (idEd) {
      var r = estado.registros.filter(function (x) { return String(x.id) === idEd; })[0];
      if (r) abrirFormReg(r);
    } else if (idBo) {
      var reg = estado.registros.filter(function (x) { return String(x.id) === idBo; })[0];
      if (!reg || !window.confirm('¿Eliminar a ' + reg.nombre + ' ' + reg.apellido + ' de ' + reg.turno_nombre + ' (' + reg.fecha_texto + ')?')) return;
      var res = await api('/api/admin/registros/' + idBo, { method: 'DELETE' });
      if (sesionCaducada(res)) return;
      setMsg($('msg-admin'), res.ok ? 'Inscripción eliminada.' : errTxt(res, 'No se pudo eliminar.'), res.ok ? 'ok' : 'error');
      await cargarAdmin();
    }
  });

  function llenarSelectTurnos() {
    var sel = $('reg-turno');
    var actual = sel.value;
    vaciar(sel);
    estado.turnos.forEach(function (t) {
      sel.appendChild(h('option', { value: String(t.id), text: t.fecha_texto + ' · ' + t.nombre + ' · ' + t.horario + ' (' + t.ocupados + '/' + t.cupo + ')' }));
    });
    if (actual) sel.value = actual;
  }

  function abrirFormReg(r) {
    var f = $('form-reg');
    f.hidden = false;
    $('form-reg-titulo').textContent = r ? 'Editar inscripción' : 'Agregar persona';
    $('reg-id').value = r ? String(r.id) : '';
    $('reg-nombre').value = r ? r.nombre : '';
    $('reg-apellido').value = r ? r.apellido : '';
    $('reg-telefono').value = r ? formatoTel(limpiarTel(r.telefono, true).d) : '';
    setMsg($('msg-reg-telefono'), '');
    $('reg-forzar').checked = false;
    $('reg-whatsapp').checked = r ? !!r.whatsapp : false;
    Array.prototype.forEach.call(document.querySelectorAll('input[name="reg-genero"]'), function (i) { i.checked = !!(r && r.genero === i.value); });
    llenarSelectTurnos();
    if (r) $('reg-turno').value = String(r.turno_id);
    setMsg($('msg-reg'), '');
    $('reg-nombre').focus();
  }
  $('btn-agregar').addEventListener('click', function () { abrirFormReg(null); });
  $('reg-cancelar').addEventListener('click', function () { $('form-reg').hidden = true; });

  $('form-reg').addEventListener('submit', async function (e) {
    e.preventDefault();
    var id = $('reg-id').value;
    var body = {
      nombre: $('reg-nombre').value, apellido: $('reg-apellido').value, telefono: $('reg-telefono').value,
      turno_id: Number($('reg-turno').value), forzar: $('reg-forzar').checked, whatsapp: $('reg-whatsapp').checked,
      genero: (document.querySelector('input[name="reg-genero"]:checked') || { value: '' }).value,
    };
    var r = await api(id ? '/api/admin/registros/' + id : '/api/admin/registros', { method: id ? 'PUT' : 'POST', body: body });
    if (sesionCaducada(r)) return;
    if (!r.ok) { setMsg($('msg-reg'), errTxt(r, 'No se pudo guardar.'), 'error'); return; }
    $('form-reg').hidden = true;
    setMsg($('msg-admin'), id ? 'Inscripción actualizada.' : 'Persona agregada.', 'ok');
    await cargarAdmin();
  });

  /* ---------- Turnos ---------- */
  function pintarTurnos() {
    var cont = $('lista-turnos');
    vaciar(cont);
    if (!estado.turnos.length) { cont.appendChild(h('p', { class: 'ayuda', text: 'Todavía no hay turnos.' })); return; }
    var dia = null;
    estado.turnos.forEach(function (t) {
      if (!dia || dia !== t.fecha) { dia = t.fecha; cont.appendChild(h('h3', { class: 'dia__t', text: t.fecha_texto })); }
      cont.appendChild(h('div', { class: 'item-turno' },
        h('div', { class: 'item-turno__info' },
          h('span', { class: 'turno__nombre', text: t.nombre }),
          h('span', { class: 'turno__hora', text: t.horario }),
          h('span', { class: 'turno__hora', text: 'Inscritos: ' + t.ocupados + ' / cupo ' + t.cupo })),
        h('div', { class: 'acc' },
          h('button', { class: 'btn btn--sec btn--mini', type: 'button', 'data-editar-turno': String(t.id), 'aria-label': 'Editar ' + t.nombre + ' del ' + t.fecha_texto, text: 'Editar' }),
          h('button', { class: 'btn btn--peligro btn--mini', type: 'button', 'data-borrar-turno': String(t.id), 'aria-label': 'Eliminar ' + t.nombre + ' del ' + t.fecha_texto, text: 'Eliminar' }))));
    });
  }

  function limpiarFormTurno() {
    $('form-turno').reset();
    $('turno-id').value = '';
    $('form-turno-titulo').textContent = 'Agregar turno';
    $('turno-guardar').textContent = 'Agregar turno';
    $('turno-cancelar').hidden = true;
  }
  $('turno-cancelar').addEventListener('click', function () { limpiarFormTurno(); setMsg($('msg-turno'), ''); });

  $('lista-turnos').addEventListener('click', async function (e) {
    var btn = e.target.closest('button');
    if (!btn) return;
    var idEd = btn.getAttribute('data-editar-turno'), idBo = btn.getAttribute('data-borrar-turno');
    if (idEd) {
      var t = estado.turnos.filter(function (x) { return String(x.id) === idEd; })[0];
      if (!t) return;
      $('turno-id').value = String(t.id);
      $('turno-fecha').value = t.fecha;
      $('turno-nombre').value = t.nombre;
      $('turno-inicio').value = t.inicio;
      $('turno-fin').value = t.fin;
      $('turno-cupo').value = String(t.cupo);
      $('form-turno-titulo').textContent = 'Editar turno';
      $('turno-guardar').textContent = 'Guardar cambios';
      $('turno-cancelar').hidden = false;
      setMsg($('msg-turno'), '');
      $('turno-nombre').focus();
    } else if (idBo) {
      var tt = estado.turnos.filter(function (x) { return String(x.id) === idBo; })[0];
      if (!tt || !window.confirm('¿Eliminar el turno "' + tt.nombre + '" del ' + tt.fecha_texto + '?')) return;
      var r = await api('/api/admin/turnos/' + idBo, { method: 'DELETE' });
      if (sesionCaducada(r)) return;
      setMsg($('msg-turno'), r.ok ? 'Turno eliminado.' : errTxt(r, 'No se pudo eliminar.'), r.ok ? 'ok' : 'error');
      await cargarAdmin();
    }
  });

  $('form-turno').addEventListener('submit', async function (e) {
    e.preventDefault();
    var id = $('turno-id').value;
    var body = {
      fecha: $('turno-fecha').value, nombre: $('turno-nombre').value, inicio: $('turno-inicio').value,
      fin: $('turno-fin').value, cupo: Number($('turno-cupo').value),
    };
    var r = await api(id ? '/api/admin/turnos/' + id : '/api/admin/turnos', { method: id ? 'PUT' : 'POST', body: body });
    if (sesionCaducada(r)) return;
    if (!r.ok) { setMsg($('msg-turno'), errTxt(r, 'No se pudo guardar el turno.'), 'error'); return; }
    limpiarFormTurno();
    setMsg($('msg-turno'), id ? 'Turno actualizado.' : 'Turno agregado.', 'ok');
    await cargarAdmin();
  });

  /* ---------- Evento ---------- */
  function pintarFormEvento(ev) {
    $('ev-f-org').value = ev.organizacion;
    $('ev-f-titulo').value = ev.titulo;
    $('ev-f-subtitulo').value = ev.subtitulo.join('\n');
    $('ev-f-fechas').value = ev.fechas_texto;
  }
  $('form-evento').addEventListener('submit', async function (e) {
    e.preventDefault();
    var r = await api('/api/admin/evento', {
      method: 'PUT',
      body: { organizacion: $('ev-f-org').value, titulo: $('ev-f-titulo').value, subtitulo: $('ev-f-subtitulo').value, fechas_texto: $('ev-f-fechas').value },
    });
    if (sesionCaducada(r)) return;
    if (!r.ok) { setMsg($('msg-evento'), errTxt(r, 'No se pudo guardar.'), 'error'); return; }
    setMsg($('msg-evento'), 'Textos guardados.', 'ok');
    var ev = await api('/api/evento');
    if (ev.ok) { estado.evento = ev.data; pintarEvento(ev.data); }
  });

  /* ---------- Inicio ---------- */
  if (location.hash === '#admin') abrirAdmin();
  cargarEvento();
})();

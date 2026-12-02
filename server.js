'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const helmet = require('helmet');
const { abrirDb, sembrar } = require('./db');
const F = require('./lib/fechas');
const { validarTurno } = require('./lib/turnos');
const { normalizarTelefono } = require('./lib/telefono');
const { crearRecordatorios, crearEnviadorKapso, construirPayload } = require('./lib/recordatorios');

const VENTANA_MS = 15 * 60 * 1000;
const SESION_MS = 12 * 60 * 60 * 1000;

function intEnv(v, def) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : def;
}

function intNoNeg(v, def) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : def;
}

const KAPSO_URL_DEF = 'https://api.kapso.ai';

function leerConfig(over = {}) {
  const env = process.env;
  const urlKapso = (env.KAPSO_API_BASE_URL || '').trim();
  const cfg = {
    port: intEnv(env.PORT, 3000),
    dataDir: env.DATA_DIR || path.join(__dirname, 'data'),
    eventoConfig: path.resolve(__dirname, env.EVENTO_CONFIG || './config/evento.json'),
    adminPassword: env.ADMIN_PASSWORD || '',
    sessionSecret: env.SESSION_SECRET || '',
    tz: env.TZ_EVENTO || 'America/New_York',
    trustProxy: env.TRUST_PROXY === undefined || env.TRUST_PROXY === '' ? 1 : (Number.isNaN(Number(env.TRUST_PROXY)) ? env.TRUST_PROXY : Number(env.TRUST_PROXY)),
    kapsoApiKey: (env.KAPSO_API_KEY || '').trim(),
    kapsoPhoneNumberId: (env.KAPSO_PHONE_NUMBER_ID || '1422038784336338').trim(),
    kapsoBaseUrl: /^https:\/\//i.test(urlKapso) ? urlKapso : KAPSO_URL_DEF,
    whatsappTemplate: (env.WHATSAPP_TEMPLATE || 'recordatorio_evento').trim(),
    whatsappLang: (env.WHATSAPP_TEMPLATE_LANG || 'es').trim(),
    recordatorioHoras: intEnv(env.RECORDATORIO_HORAS, 24),
    llegadaMinutos: intNoNeg(env.LLEGADA_MINUTOS_ANTES, 30),
    recordatorioIntervaloMin: intEnv(env.RECORDATORIO_INTERVALO_MIN, 5),
    pausaEnvioMs: 300,
    enviarWhatsApp: null, // para pruebas: función(payload) -> Promise<{id}>
    limiteRegistros: 20,
    limiteLogin: 10,
    ahora: () => new Date(),
    silencioso: false,
  };
  return Object.assign(cfg, over);
}

function firmar(secret, valor) {
  return crypto.createHmac('sha256', secret).update(valor).digest('hex');
}

function iguales(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

const ALFABETO_TEMP = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

function generarTemporal() {
  let s = '';
  for (let i = 0; i < 12; i++) s += ALFABETO_TEMP[crypto.randomInt(ALFABETO_TEMP.length)];
  return s;
}

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(pw), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${h.toString('hex')}`;
}

function verificarPassword(pw, almacenado) {
  const partes = String(almacenado).split('$');
  if (partes.length !== 3 || partes[0] !== 'scrypt') return false;
  try {
    const esperado = Buffer.from(partes[2], 'hex');
    const h = crypto.scryptSync(String(pw), Buffer.from(partes[1], 'hex'), esperado.length, { N: 16384, r: 8, p: 1 });
    return h.length === esperado.length && crypto.timingSafeEqual(h, esperado);
  } catch (e) { return false; }
}

function leerCookie(req, nombre) {
  const h = req.headers.cookie;
  if (!h) return null;
  for (const parte of h.split(';')) {
    const i = parte.indexOf('=');
    if (i < 0) continue;
    if (parte.slice(0, i).trim() === nombre) {
      try { return decodeURIComponent(parte.slice(i + 1).trim()); } catch (e) { return null; }
    }
  }
  return null;
}

function limitador(max, mensaje) {
  const hits = new Map();
  const timer = setInterval(() => {
    const ahora = Date.now();
    for (const [k, v] of hits) if (v.reset <= ahora) hits.delete(k);
  }, 60 * 1000);
  timer.unref();
  return (req, res, next) => {
    const ahora = Date.now();
    const ip = req.ip || 'desconocida';
    let e = hits.get(ip);
    if (!e || e.reset <= ahora) { e = { n: 0, reset: ahora + VENTANA_MS }; hits.set(ip, e); }
    e.n++;
    if (e.n > max) {
      res.set('Retry-After', String(Math.ceil((e.reset - ahora) / 1000)));
      return res.status(429).json({ error: mensaje });
    }
    next();
  };
}

// Etiqueta legible de un turno para mensajes: "Turno 1" del Viernes 15 de enero (4:00 PM a 7:00 PM)
function etiquetaTurno(t) {
  return `"${t.nombre}" del ${F.fechaLarga(t.fecha)} (${F.rangoHorario(t.inicio, t.fin)})`;
}

function turnoPublico(t) {
  return {
    id: t.id,
    nombre: t.nombre,
    inicio: t.inicio,
    fin: t.fin,
    horario: F.rangoHorario(t.inicio, t.fin),
    cruza_medianoche: F.cruzaMedianoche(t.inicio, t.fin),
    cupo: t.cupo,
    ocupados: t.ocupados,
    disponibles: Math.max(0, t.cupo - t.ocupados),
  };
}

function createApp(over = {}) {
  const cfg = leerConfig(over);
  const log = cfg.silencioso ? () => {} : (...a) => console.warn(...a);
  if (!cfg.sessionSecret) {
    cfg.sessionSecret = crypto.randomBytes(32).toString('hex');
    log('ADVERTENCIA: SESSION_SECRET no definido; se generó uno aleatorio (las sesiones se perderán al reiniciar).');
  }

  const db = abrirDb(cfg.dataDir);
  sembrar(db, cfg.eventoConfig, log);

  const aj = {
    leer: db.prepare('SELECT valor FROM ajustes WHERE clave = ?'),
    guardar: db.prepare('INSERT INTO ajustes (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor'),
  };
  const leerAjuste = (k) => { const r = aj.leer.get(k); return r ? r.valor : null; };
  if (leerAjuste('admin_version') === null) aj.guardar.run('admin_version', '1');
  const versionAdmin = () => leerAjuste('admin_version') || '1';

  // Contraseña temporal: solo si aún no hay una contraseña definitiva guardada.
  let tempPassword = null;
  if (!leerAjuste('admin_hash')) {
    tempPassword = cfg.adminPassword || generarTemporal();
    if (!cfg.adminPassword) log(`Contraseña TEMPORAL de administrador: ${tempPassword} (cámbiala en el primer ingreso)`);
  }

  const enviarWA = cfg.enviarWhatsApp || (cfg.kapsoApiKey ? crearEnviadorKapso(cfg) : null);
  const recordatorios = crearRecordatorios({ db, cfg, enviar: enviarWA, log });

  const SEL_TURNO = 'SELECT t.*, (SELECT COUNT(*) FROM registros r WHERE r.turno_id = t.id) AS ocupados FROM turnos t';
  const q = {
    turnos: db.prepare(`${SEL_TURNO} ORDER BY t.fecha, t.orden, t.inicio, t.id`),
    turnoPorId: db.prepare(`${SEL_TURNO} WHERE t.id = ?`),
    maxOrden: db.prepare('SELECT COALESCE(MAX(orden), 0) AS m FROM turnos WHERE fecha = ?'),
    insTurno: db.prepare('INSERT INTO turnos (fecha, nombre, inicio, fin, cupo, orden) VALUES (?, ?, ?, ?, ?, ?)'),
    updTurno: db.prepare('UPDATE turnos SET fecha = ?, nombre = ?, inicio = ?, fin = ?, cupo = ?, orden = ? WHERE id = ?'),
    delTurno: db.prepare('DELETE FROM turnos WHERE id = ?'),
    contarRegsTurno: db.prepare('SELECT COUNT(*) AS n FROM registros WHERE turno_id = ?'),
    duplicado: db.prepare('SELECT id FROM registros WHERE turno_id = ? AND telefono_digits = ?'),
    duplicadoOtro: db.prepare('SELECT id FROM registros WHERE turno_id = ? AND telefono_digits = ? AND id != ?'),
    insertar: db.prepare('INSERT INTO registros (turno_id, nombre, apellido, telefono, telefono_digits, creado, whatsapp_optin, genero) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    regPorId: db.prepare('SELECT * FROM registros WHERE id = ?'),
    actualizar: db.prepare('UPDATE registros SET turno_id = ?, nombre = ?, apellido = ?, telefono = ?, telefono_digits = ?, whatsapp_optin = ?, genero = ? WHERE id = ?'),
    generoPorTelefono: db.prepare('UPDATE registros SET genero = ? WHERE telefono_digits = ?'),
    resetRecordatorio: db.prepare('UPDATE registros SET recordatorio_estado = NULL, recordatorio_intentos = 0, recordatorio_enviado_en = NULL, recordatorio_msg_id = NULL, recordatorio_error = NULL WHERE id = ?'),
    cuentaWA: db.prepare("SELECT COALESCE(SUM(whatsapp_optin = 1 AND recordatorio_estado IS NULL), 0) AS pendientes, COALESCE(SUM(recordatorio_estado = 'enviado'), 0) AS enviados, COALESCE(SUM(recordatorio_estado = 'error'), 0) AS errores FROM registros"),
    borrar: db.prepare('DELETE FROM registros WHERE id = ?'),
    todos: db.prepare(`SELECT r.id, r.turno_id, r.nombre, r.apellido, r.telefono, r.creado,
        r.whatsapp_optin, r.genero, r.recordatorio_estado, r.recordatorio_intentos, r.recordatorio_enviado_en, r.recordatorio_error,
        t.fecha, t.nombre AS turno_nombre, t.inicio, t.fin, t.orden
      FROM registros r JOIN turnos t ON t.id = r.turno_id
      ORDER BY t.fecha, t.orden, t.inicio, t.id, r.creado, r.id`),
    evLeer: db.prepare('SELECT clave, valor FROM evento'),
    evGuardar: db.prepare('INSERT INTO evento (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor'),
  };

  function textosEvento() {
    const m = {};
    for (const r of q.evLeer.all()) m[r.clave] = r.valor;
    return {
      organizacion: m.organizacion || '',
      titulo: m.titulo || 'Registro de servidores',
      subtitulo: (m.subtitulo || '').split('\n').filter((s) => s.trim() !== ''),
      fechas_texto: m.fechas_texto || '',
    };
  }

  function agruparTurnos(filas) {
    const dias = [];
    for (const t of filas) {
      let d = dias[dias.length - 1];
      if (!d || d.fecha !== t.fecha) { d = { fecha: t.fecha, fecha_texto: F.fechaLarga(t.fecha), turnos: [] }; dias.push(d); }
      d.turnos.push(turnoPublico(t));
    }
    return dias;
  }

  // Valida nombre/apellido/teléfono. Devuelve {error} o {nombre, apellido, digits, telefono}.
  function validarPersona(b) {
    if (!b || typeof b !== 'object') return { error: 'Solicitud inválida.' };
    const nombre = typeof b.nombre === 'string' ? b.nombre.trim() : '';
    const apellido = typeof b.apellido === 'string' ? b.apellido.trim() : '';
    if (nombre.length < 1 || nombre.length > 60) return { error: 'El nombre debe tener entre 1 y 60 caracteres.' };
    if (apellido.length < 1 || apellido.length > 60) return { error: 'El apellido debe tener entre 1 y 60 caracteres.' };
    const t = normalizarTelefono(b.telefono);
    if (t.error) return { error: t.error };
    const g = leerGenero(b.genero);
    if (g === undefined) return { error: 'Género inválido.' };
    return { nombre, apellido, digits: t.digits, telefono: t.telefono, whatsapp: b.whatsapp === true, genero: g, generoDado: 'genero' in b };
  }

  // 'M' | 'F' | null (sin indicar); undefined si el valor no es válido.
  function leerGenero(v) {
    if (v === 'M' || v === 'F') return v;
    if (v === undefined || v === null || v === '') return null;
    return undefined;
  }

  // Cuenta e inserta dentro de una única transacción inmediata: el cupo no puede excederse.
  // Todo o nada: si algún turno falla no se registra ninguno.
  const registrarTurnos = db.transaction((p, ids) => {
    const errores = [];
    const aInsertar = [];
    for (const id of ids) {
      const t = q.turnoPorId.get(id);
      if (!t) { errores.push({ turno_id: id, motivo: 'no_existe', error: 'Uno de los turnos elegidos ya no existe. Actualiza la página.' }); continue; }
      if (q.duplicado.get(id, p.digits)) {
        errores.push({ turno_id: id, motivo: 'duplicado', error: `Este número de celular ya está registrado en el turno ${etiquetaTurno(t)}.` });
      } else if (t.ocupados >= t.cupo) {
        errores.push({ turno_id: id, motivo: 'lleno', error: `El turno ${etiquetaTurno(t)} ya está completo.` });
      } else {
        aInsertar.push(t);
      }
    }
    if (errores.length) return { errores };
    const ahora = Date.now();
    for (const t of aInsertar) q.insertar.run(t.id, p.nombre, p.apellido, p.telefono, p.digits, ahora, p.whatsapp ? 1 : 0, p.genero);
    return { registrados: aInsertar };
  }).immediate;

  function procesarRegistro(req, res) {
    const p = validarPersona(req.body);
    if (p.error) return res.status(400).json({ error: p.error });
    if (!p.genero) return res.status(400).json({ error: 'Elige tu género.' });
    const ids = req.body.turnos;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 20) {
      return res.status(400).json({ error: 'Elige entre 1 y 20 turnos.' });
    }
    if (!ids.every((x) => Number.isInteger(x) && x > 0)) return res.status(400).json({ error: 'Turnos inválidos.' });
    const r = registrarTurnos(p, [...new Set(ids)]);
    if (r.errores) return res.status(409).json({ error: r.errores.map((e) => e.error).join(' '), errores: r.errores });
    res.status(201).json({
      ok: true,
      registrados: r.registrados.map((t) => ({
        turno_id: t.id, nombre: t.nombre, fecha: t.fecha, fecha_texto: F.fechaLarga(t.fecha), horario: F.rangoHorario(t.inicio, t.fin),
      })),
    });
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.trustProxy);
  app.locals.db = db;
  app.locals.config = cfg;
  app.locals.tempPassword = tempPassword;
  app.locals.recordatorios = recordatorios;

  app.get('/healthz', (req, res) => res.type('text/plain').send('ok'));

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
  }));
  app.use(express.json({ limit: '10kb' }));

  // ---------- API pública ----------
  app.get('/api/evento', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ ...textosEvento(), hoy: F.hoyEn(cfg.tz, cfg.ahora()), dias: agruparTurnos(q.turnos.all()) });
  });

  app.post('/api/registros', limitador(cfg.limiteRegistros, 'Demasiados intentos. Inténtalo de nuevo en unos minutos.'), procesarRegistro);

  // ---------- Administración ----------
  const limiteLogin = limitador(cfg.limiteLogin, 'Demasiados intentos de acceso. Inténtalo de nuevo en unos minutos.');

  // Devuelve 't' (contraseña temporal), 'p' (permanente) o null si no hay sesión válida.
  function modoSesion(req) {
    const c = leerCookie(req, 'admin');
    if (!c) return null;
    const partes = c.split('.');
    if (partes.length !== 3) return null;
    const [exp, modo, sig] = partes;
    if (!/^\d+$/.test(exp) || (modo !== 't' && modo !== 'p')) return null;
    const esperada = firmar(cfg.sessionSecret, `admin.${exp}.${modo}.${versionAdmin()}`);
    if (sig.length !== esperada.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(esperada))) return null;
    return Number(exp) > Date.now() ? modo : null;
  }
  function requiereSesion(req, res, next) {
    if (!modoSesion(req)) return res.status(401).json({ error: 'Acceso no autorizado.' });
    res.set('Cache-Control', 'no-store');
    next();
  }
  function requiereAdmin(req, res, next) {
    const modo = modoSesion(req);
    if (!modo) return res.status(401).json({ error: 'Acceso no autorizado.' });
    if (modo === 't') return res.status(403).json({ error: 'Debes cambiar la contraseña temporal antes de continuar.', motivo: 'debe_cambiar' });
    res.set('Cache-Control', 'no-store');
    next();
  }
  function emitirSesion(req, res, modo) {
    const exp = String(Date.now() + SESION_MS);
    res.cookie('admin', `${exp}.${modo}.${firmar(cfg.sessionSecret, `admin.${exp}.${modo}.${versionAdmin()}`)}`, {
      httpOnly: true, secure: req.secure, sameSite: 'strict', maxAge: SESION_MS, path: '/',
    });
  }
  // Verifica contra la contraseña vigente (hash o temporal).
  function passwordVigente(pw) {
    const hash = leerAjuste('admin_hash');
    if (hash) return verificarPassword(pw, hash);
    return tempPassword !== null && iguales(pw, tempPassword);
  }

  app.post('/api/admin/login', limiteLogin, (req, res) => {
    const pw = req.body && typeof req.body.password === 'string' ? req.body.password : '';
    if (!passwordVigente(pw)) return res.status(401).json({ error: 'Contraseña incorrecta.' });
    emitirSesion(req, res, leerAjuste('admin_hash') ? 'p' : 't');
    res.json({ ok: true });
  });

  app.post('/api/admin/password', limiteLogin, requiereSesion, (req, res) => {
    const b = req.body || {};
    const actual = typeof b.actual === 'string' ? b.actual : '';
    const nueva = typeof b.nueva === 'string' ? b.nueva : '';
    if (!passwordVigente(actual)) return res.status(401).json({ error: 'La contraseña actual es incorrecta.' });
    if (nueva.length < 10) return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 10 caracteres.' });
    if (nueva.length > 100) return res.status(400).json({ error: 'La nueva contraseña no puede tener más de 100 caracteres.' });
    if (nueva === actual) return res.status(400).json({ error: 'La nueva contraseña debe ser distinta de la actual.' });
    if ((tempPassword !== null && nueva === tempPassword) || (cfg.adminPassword && nueva === cfg.adminPassword)) {
      return res.status(400).json({ error: 'La nueva contraseña no puede ser la contraseña temporal.' });
    }
    db.transaction(() => {
      aj.guardar.run('admin_hash', hashPassword(nueva));
      aj.guardar.run('admin_version', String(parseInt(versionAdmin(), 10) + 1));
    })();
    tempPassword = null;
    app.locals.tempPassword = null;
    emitirSesion(req, res, 'p');
    res.json({ ok: true });
  });

  app.post('/api/admin/logout', (req, res) => {
    res.clearCookie('admin', { httpOnly: true, secure: req.secure, sameSite: 'strict', path: '/' });
    res.json({ ok: true });
  });

  app.get('/api/admin/me', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const modo = modoSesion(req);
    res.json({ admin: !!modo, debeCambiar: modo === 't' });
  });

  // --- Registros ---
  const conTurno = (r) => ({
    id: r.id, turno_id: r.turno_id, nombre: r.nombre, apellido: r.apellido, telefono: r.telefono, creado: r.creado,
    fecha: r.fecha, fecha_texto: F.fechaLarga(r.fecha), turno_nombre: r.turno_nombre,
    inicio: r.inicio, fin: r.fin, horario: F.rangoHorario(r.inicio, r.fin),
    whatsapp: r.whatsapp_optin === 1,
    genero: r.genero || null,
    recordatorio: r.whatsapp_optin === 1 ? (r.recordatorio_estado || 'pendiente') : null,
    recordatorio_enviado_en: r.recordatorio_enviado_en || null,
    recordatorio_error: r.recordatorio_error || null,
  });

  app.get('/api/admin/registros', requiereAdmin, (req, res) => {
    res.json({ registros: q.todos.all().map(conTurno) });
  });

  app.get('/api/admin/registros.csv', requiereAdmin, (req, res) => {
    const celda = (s) => {
      let v = String(s);
      if (/^[=+\-@\t\r]/.test(v)) v = '\'' + v; // evita inyección de fórmulas en hojas de cálculo
      return '"' + v.replace(/"/g, '""') + '"';
    };
    const filas = q.todos.all().map((r) => [
      r.fecha, F.fechaLarga(r.fecha), r.turno_nombre, F.rangoHorario(r.inicio, r.fin),
      r.nombre, r.apellido, r.genero === 'M' ? 'Masculino' : r.genero === 'F' ? 'Femenino' : '', r.telefono, new Date(r.creado).toISOString(),
      r.whatsapp_optin === 1 ? 'Sí' : 'No', r.whatsapp_optin === 1 ? (r.recordatorio_estado || 'pendiente') : '',
    ].map(celda).join(','));
    const csv = '﻿' + ['Fecha,Dia,Turno,Horario,Nombre,Apellido,Genero,Telefono,Registrado,WhatsApp,Recordatorio', ...filas].join('\r\n') + '\r\n';
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="servidores-guadalupe.csv"');
    res.send(csv);
  });

  function leerTurnoId(v) {
    const id = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  const crearAdmin = db.transaction((p, turnoId, forzar) => {
    const t = q.turnoPorId.get(turnoId);
    if (!t) return { status: 404, error: 'El turno no existe.' };
    if (q.duplicado.get(turnoId, p.digits)) return { status: 409, motivo: 'duplicado', error: `Este número de celular ya está registrado en el turno ${etiquetaTurno(t)}.` };
    if (t.ocupados >= t.cupo && !forzar) return { status: 409, motivo: 'lleno', error: `El turno ${etiquetaTurno(t)} ya está completo. Marca "Permitir exceder el cupo" para agregarlo de todos modos.` };
    const r = q.insertar.run(turnoId, p.nombre, p.apellido, p.telefono, p.digits, Date.now(), p.whatsapp ? 1 : 0, p.genero);
    return { id: Number(r.lastInsertRowid) };
  }).immediate;

  app.post('/api/admin/registros', requiereAdmin, (req, res) => {
    const b = req.body || {};
    const p = validarPersona(b);
    if (p.error) return res.status(400).json({ error: p.error });
    const turnoId = leerTurnoId(b.turno_id);
    if (!turnoId) return res.status(400).json({ error: 'Elige un turno.' });
    const r = crearAdmin(p, turnoId, b.forzar === true);
    if (r.error) return res.status(r.status).json({ error: r.error, motivo: r.motivo });
    res.status(201).json({ ok: true, id: r.id });
  });

  const actualizarAdmin = db.transaction((id, p, turnoId, forzar, whatsapp) => {
    const t = q.turnoPorId.get(turnoId);
    if (!t) return { status: 404, error: 'El turno no existe.' };
    if (q.duplicadoOtro.get(turnoId, p.digits, id)) return { status: 409, motivo: 'duplicado', error: `Este número de celular ya está registrado en el turno ${etiquetaTurno(t)}.` };
    const actual = q.regPorId.get(id);
    const ocupados = actual.turno_id === turnoId ? t.ocupados - 1 : t.ocupados;
    if (ocupados >= t.cupo && !forzar) return { status: 409, motivo: 'lleno', error: `El turno ${etiquetaTurno(t)} ya está completo. Marca "Permitir exceder el cupo" para moverlo de todos modos.` };
    const optin = typeof whatsapp === 'boolean' ? whatsapp : actual.whatsapp_optin === 1;
    const genero = p.generoDado ? p.genero : actual.genero;
    q.actualizar.run(turnoId, p.nombre, p.apellido, p.telefono, p.digits, optin ? 1 : 0, genero, id);
    // Un turno nuevo necesita su propio recordatorio; un teléfono nuevo, solo si aún no se había enviado.
    if (actual.turno_id !== turnoId || (actual.telefono_digits !== p.digits && actual.recordatorio_estado !== 'enviado')) q.resetRecordatorio.run(id);
    return {};
  }).immediate;

  app.put('/api/admin/registros/:id', requiereAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || !q.regPorId.get(id)) return res.status(404).json({ error: 'Registro no encontrado.' });
    const b = req.body || {};
    const p = validarPersona(b);
    if (p.error) return res.status(400).json({ error: p.error });
    const turnoId = leerTurnoId(b.turno_id);
    if (!turnoId) return res.status(400).json({ error: 'Elige un turno.' });
    const r = actualizarAdmin(id, p, turnoId, b.forzar === true, typeof b.whatsapp === 'boolean' ? b.whatsapp : null);
    if (r.error) return res.status(r.status).json({ error: r.error, motivo: r.motivo });
    res.json({ ok: true });
  });

  // Cambio rápido de género desde la lista de inscritos (aplica a todos los turnos de ese celular).
  app.put('/api/admin/registros/:id/genero', requiereAdmin, (req, res) => {
    const id = Number(req.params.id);
    const actual = Number.isInteger(id) ? q.regPorId.get(id) : null;
    if (!actual) return res.status(404).json({ error: 'Registro no encontrado.' });
    const g = leerGenero(req.body && req.body.genero);
    if (g === undefined) return res.status(400).json({ error: 'Género inválido.' });
    const r = q.generoPorTelefono.run(g, actual.telefono_digits);
    res.json({ ok: true, actualizados: r.changes });
  });

  app.delete('/api/admin/registros/:id', requiereAdmin, (req, res) => {
    const id = Number(req.params.id);
    const r = Number.isInteger(id) ? q.borrar.run(id) : { changes: 0 };
    if (!r.changes) return res.status(404).json({ error: 'Registro no encontrado.' });
    res.json({ ok: true });
  });

  // --- WhatsApp ---
  const limitePrueba = limitador(10, 'Demasiadas pruebas de WhatsApp. Inténtalo de nuevo en unos minutos.');

  function respuestaErrorEnvio(res, e) {
    if (e && e.status) return res.status(e.status).json({ error: e.message });
    return res.status(502).json({ error: `No se pudo enviar el mensaje de WhatsApp: ${String((e && e.message) || 'error desconocido').slice(0, 200)}` });
  }

  app.get('/api/admin/whatsapp/estado', requiereAdmin, (req, res) => {
    const c = q.cuentaWA.get();
    res.json({
      activo: !!enviarWA,
      plantilla: cfg.whatsappTemplate,
      phone_number_id: cfg.kapsoPhoneNumberId,
      pendientes: c.pendientes, enviados: c.enviados, errores: c.errores,
    });
  });

  app.post('/api/admin/registros/:id/recordatorio', requiereAdmin, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || !q.regPorId.get(id)) return res.status(404).json({ error: 'Registro no encontrado.' });
    if (!enviarWA) return res.status(503).json({ error: 'Los recordatorios de WhatsApp están desactivados (falta KAPSO_API_KEY).' });
    try {
      const r = await recordatorios.enviarRegistro(id);
      res.json({ ok: true, id: r && r.id ? r.id : null });
    } catch (e) { respuestaErrorEnvio(res, e); }
  });

  app.post('/api/admin/whatsapp/prueba', requiereAdmin, limitePrueba, async (req, res) => {
    const t = normalizarTelefono(req.body && req.body.telefono);
    if (t.error) return res.status(400).json({ error: t.error });
    if (!enviarWA) return res.status(503).json({ error: 'Los recordatorios de WhatsApp están desactivados (falta KAPSO_API_KEY).' });
    const turno = q.turnos.all()[0] || { fecha: F.hoyEn(cfg.tz, cfg.ahora()), inicio: '20:00', fin: '01:00' };
    const payload = construirPayload(cfg, { nombre: 'Prueba', fecha: turno.fecha, inicio: turno.inicio, fin: turno.fin, digits: t.digits });
    try {
      const r = await enviarWA(payload);
      res.json({ ok: true, id: r && r.id ? r.id : null });
    } catch (e) { respuestaErrorEnvio(res, e); }
  });

  // --- Turnos ---
  const turnoAdmin = (t) => ({ ...turnoPublico(t), fecha: t.fecha, fecha_texto: F.fechaLarga(t.fecha), orden: t.orden });

  app.get('/api/admin/turnos', requiereAdmin, (req, res) => {
    res.json({ turnos: q.turnos.all().map(turnoAdmin) });
  });

  app.post('/api/admin/turnos', requiereAdmin, (req, res) => {
    const v = validarTurno(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const t = v.valor;
    const orden = Number.isInteger(req.body.orden) && req.body.orden >= 0 ? req.body.orden : q.maxOrden.get(t.fecha).m + 1;
    const r = q.insTurno.run(t.fecha, t.nombre, t.inicio, t.fin, t.cupo, orden);
    res.status(201).json({ ok: true, turno: turnoAdmin(q.turnoPorId.get(Number(r.lastInsertRowid))) });
  });

  const actualizarTurno = db.transaction((id, t, orden) => {
    const actual = q.turnoPorId.get(id);
    if (!actual) return { status: 404, error: 'Turno no encontrado.' };
    if (t.cupo < actual.ocupados) return { status: 409, error: `El cupo no puede ser menor que los inscritos actuales (${actual.ocupados}).` };
    q.updTurno.run(t.fecha, t.nombre, t.inicio, t.fin, t.cupo, orden === null ? actual.orden : orden, id);
    return {};
  }).immediate;

  app.put('/api/admin/turnos/:id', requiereAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || !q.turnoPorId.get(id)) return res.status(404).json({ error: 'Turno no encontrado.' });
    const v = validarTurno(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const orden = Number.isInteger(req.body.orden) && req.body.orden >= 0 ? req.body.orden : null;
    const r = actualizarTurno(id, v.valor, orden);
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.json({ ok: true, turno: turnoAdmin(q.turnoPorId.get(id)) });
  });

  const borrarTurno = db.transaction((id) => {
    if (!q.turnoPorId.get(id)) return { status: 404, error: 'Turno no encontrado.' };
    const n = q.contarRegsTurno.get(id).n;
    if (n > 0) return { status: 409, error: `No se puede eliminar: el turno tiene ${n} inscrito${n === 1 ? '' : 's'}. Elimina o mueve primero esas inscripciones.` };
    q.delTurno.run(id);
    return {};
  }).immediate;

  app.delete('/api/admin/turnos/:id', requiereAdmin, (req, res) => {
    const id = Number(req.params.id);
    const r = Number.isInteger(id) ? borrarTurno(id) : { status: 404, error: 'Turno no encontrado.' };
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.json({ ok: true });
  });

  // --- Evento (textos) ---
  app.put('/api/admin/evento', requiereAdmin, (req, res) => {
    const b = req.body || {};
    const organizacion = typeof b.organizacion === 'string' ? b.organizacion.trim() : '';
    const titulo = typeof b.titulo === 'string' ? b.titulo.trim() : '';
    const fechasTexto = typeof b.fechas_texto === 'string' ? b.fechas_texto.trim() : '';
    let lineas = b.subtitulo;
    if (typeof lineas === 'string') lineas = lineas.split('\n');
    if (lineas === undefined) lineas = [];
    if (!Array.isArray(lineas) || !lineas.every((s) => typeof s === 'string')) return res.status(400).json({ error: 'El subtítulo no es válido.' });
    lineas = lineas.map((s) => s.trim()).filter((s) => s !== '');
    if (organizacion.length > 80) return res.status(400).json({ error: 'La organización no puede pasar de 80 caracteres.' });
    if (titulo.length < 1 || titulo.length > 120) return res.status(400).json({ error: 'El título debe tener entre 1 y 120 caracteres.' });
    if (lineas.length > 5 || lineas.some((s) => s.length > 200)) return res.status(400).json({ error: 'El subtítulo admite hasta 5 líneas de 200 caracteres.' });
    if (fechasTexto.length > 120) return res.status(400).json({ error: 'El texto de fechas no puede pasar de 120 caracteres.' });
    db.transaction(() => {
      q.evGuardar.run('organizacion', organizacion);
      q.evGuardar.run('titulo', titulo);
      q.evGuardar.run('subtitulo', lineas.join('\n'));
      q.evGuardar.run('fechas_texto', fechasTexto);
    })();
    res.json({ ok: true, evento: textosEvento() });
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'No encontrado.' }));
  app.use(express.static(path.join(__dirname, 'public')));

  // JSON inválido / demasiado grande y otros errores
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Solicitud demasiado grande.' });
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Solicitud inválida.' });
    console.error(err);
    res.status(500).json({ error: 'Error interno del servidor.' });
  });

  app.close = () => { recordatorios.detener(); try { db.close(); } catch (e) { /* ya cerrada */ } };
  return app;
}

module.exports = { createApp, leerConfig };

if (require.main === module) {
  const cfg = leerConfig();
  const app = createApp();
  app.locals.recordatorios.iniciar();
  const server = app.listen(cfg.port, () => console.log(`Registro de servidores escuchando en el puerto ${cfg.port}`));
  const salir = () => server.close(() => { app.close(); process.exit(0); });
  process.on('SIGTERM', salir);
  process.on('SIGINT', salir);
}

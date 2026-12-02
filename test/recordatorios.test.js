'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { abrirDb } = require('../db');
const F = require('../lib/fechas');
const { crearRecordatorios } = require('../lib/recordatorios');
const { createApp } = require('../server');

const TZ = 'America/New_York';
const CFG = {
  tz: TZ, recordatorioHoras: 24, llegadaMinutos: 30, recordatorioIntervaloMin: 5,
  whatsappTemplate: 'recordatorio_evento', whatsappLang: 'es', pausaEnvioMs: 0,
};
const HORA = 3600e3;

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'ibrahim-wa-')); }

function nuevoDb() {
  const d = tmp();
  const db = abrirDb(d);
  let n = 0;
  const api = {
    db,
    turno: (fecha, inicio, fin) => Number(db.prepare('INSERT INTO turnos (fecha, nombre, inicio, fin, cupo) VALUES (?, ?, ?, ?, 10)').run(fecha, 'T', inicio, fin).lastInsertRowid),
    reg: (turnoId, { nombre = 'Ana María', optin = 1 } = {}) => {
      n++;
      const dig = '30555501' + String(n).padStart(2, '0');
      return Number(db.prepare('INSERT INTO registros (turno_id, nombre, apellido, telefono, telefono_digits, creado, whatsapp_optin) VALUES (?, ?, ?, ?, ?, 1, ?)')
        .run(turnoId, nombre, 'Pérez', `(${dig.slice(0, 3)})-${dig.slice(3, 6)}-${dig.slice(6)}`, dig, optin).lastInsertRowid);
    },
    fila: (id) => db.prepare('SELECT * FROM registros WHERE id = ?').get(id),
    limpiar: () => { db.close(); fs.rmSync(d, { recursive: true, force: true }); },
  };
  return api;
}

test('epochLocal respeta el horario de verano', () => {
  assert.equal(new Date(F.epochLocal('2026-12-11', '20:00', TZ)).toISOString(), '2026-12-12T01:00:00.000Z'); // EST
  assert.equal(new Date(F.epochLocal('2026-07-01', '20:00', TZ)).toISOString(), '2026-07-02T00:00:00.000Z'); // EDT
  assert.equal(F.epochLocal('2026-13-01', '20:00', TZ), null);
});

test('horaLlegada y rangoHorarioSimple', () => {
  assert.equal(F.horaLlegada('20:00', 30), '7:30 PM');
  assert.equal(F.horaLlegada('00:15', 30), '11:45 PM');
  assert.equal(F.rangoHorarioSimple('20:00', '01:00'), '8:00 PM a 1:00 AM');
});

test('migración: agrega columnas a una base antigua sin perder filas', () => {
  const d = tmp();
  try {
    const viejo = new Database(path.join(d, 'ibrahim.db'));
    viejo.exec(`
      CREATE TABLE turnos (id INTEGER PRIMARY KEY, fecha TEXT NOT NULL, nombre TEXT NOT NULL, inicio TEXT NOT NULL, fin TEXT NOT NULL, cupo INTEGER NOT NULL, orden INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE registros (id INTEGER PRIMARY KEY, turno_id INTEGER NOT NULL REFERENCES turnos(id) ON DELETE RESTRICT, nombre TEXT NOT NULL, apellido TEXT NOT NULL, telefono TEXT NOT NULL, telefono_digits TEXT NOT NULL, creado INTEGER NOT NULL, UNIQUE (turno_id, telefono_digits));
      INSERT INTO turnos (fecha, nombre, inicio, fin, cupo) VALUES ('2026-12-11', 'T1', '20:00', '01:00', 5);
      INSERT INTO registros (turno_id, nombre, apellido, telefono, telefono_digits, creado) VALUES (1, 'Ana', 'Pérez', '(305)-555-0100', '3055550100', 1);
    `);
    viejo.close();
    for (let i = 0; i < 2; i++) { // la segunda apertura debe ser idempotente
      const db = abrirDb(d);
      const cols = db.prepare('PRAGMA table_info(registros)').all().map((c) => c.name);
      for (const c of ['whatsapp_optin', 'recordatorio_estado', 'recordatorio_intentos', 'recordatorio_enviado_en', 'recordatorio_msg_id', 'recordatorio_error']) assert.ok(cols.includes(c), c);
      const f = db.prepare('SELECT * FROM registros').get();
      assert.equal(f.nombre, 'Ana');
      assert.equal(f.whatsapp_optin, 0);
      assert.equal(f.recordatorio_estado, null);
      assert.equal(f.recordatorio_intentos, 0);
      db.close();
    }
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('revisar: solo con opt-in, dentro de la ventana, una sola vez, con el payload correcto', async () => {
  const t = nuevoDb();
  try {
    const turno = t.turno('2026-12-11', '20:00', '01:00');
    const inicio = F.epochLocal('2026-12-11', '20:00', TZ);
    const si = t.reg(turno);
    const no = t.reg(turno, { optin: 0 });
    const enviados = [];
    let ahora = inicio - 25 * HORA;
    const r = crearRecordatorios({ db: t.db, cfg: CFG, enviar: async (p) => { enviados.push(p); return { id: 'wamid.X' + enviados.length }; }, ahora: () => ahora });

    await r.revisar(); // aún fuera de la ventana
    assert.equal(enviados.length, 0);

    ahora = inicio - 23 * HORA;
    await r.revisar();
    assert.equal(enviados.length, 1);
    const p = enviados[0];
    assert.equal(p.messaging_product, 'whatsapp');
    assert.equal(p.to, '+1' + t.fila(si).telefono_digits);
    assert.equal(p.type, 'template');
    assert.equal(p.template.name, 'recordatorio_evento');
    assert.deepEqual(p.template.language, { code: 'es' });
    assert.deepEqual(p.template.components[0].parameters.map((x) => x.text), ['Ana', 'Viernes 11 de diciembre', '8:00 PM a 1:00 AM', '7:30 PM']);
    assert.ok(p.template.components[0].parameters.every((x) => x.type === 'text'));
    const f = t.fila(si);
    assert.equal(f.recordatorio_estado, 'enviado');
    assert.equal(f.recordatorio_msg_id, 'wamid.X1');
    assert.equal(f.recordatorio_enviado_en, ahora);
    assert.equal(t.fila(no).recordatorio_estado, null);

    await r.revisar(); // no se repite
    assert.equal(enviados.length, 1);
  } finally { t.limpiar(); }
});

test('revisar: no envía una vez iniciado el turno ni antes de 24 h (límite exacto incluido)', async () => {
  const t = nuevoDb();
  try {
    const turno = t.turno('2026-12-11', '20:00', '01:00');
    const inicio = F.epochLocal('2026-12-11', '20:00', TZ);
    const id = t.reg(turno);
    let ahora = inicio; // ya empezó
    const enviados = [];
    const r = crearRecordatorios({ db: t.db, cfg: CFG, enviar: async (p) => { enviados.push(p); return { id: 'w' }; }, ahora: () => ahora });
    await r.revisar();
    assert.equal(enviados.length, 0);
    ahora = inicio - 24 * HORA; // justo 24 h antes
    await r.revisar();
    assert.equal(enviados.length, 1);
    assert.equal(t.fila(id).recordatorio_estado, 'enviado');
  } finally { t.limpiar(); }
});

test('revisar: error incrementa intentos, reintenta y deja de intentar tras 6', async () => {
  const t = nuevoDb();
  try {
    const turno = t.turno('2026-12-11', '20:00', '01:00');
    const inicio = F.epochLocal('2026-12-11', '20:00', TZ);
    const id = t.reg(turno);
    let fallar = true;
    let llamadas = 0;
    const logs = [];
    const r = crearRecordatorios({
      db: t.db, cfg: CFG, log: (m) => logs.push(m), ahora: () => inicio - HORA,
      enviar: async () => { llamadas++; if (fallar) throw new Error('Kapso respondió 500'); return { id: 'w2' }; },
    });
    await r.revisar();
    let f = t.fila(id);
    assert.equal(f.recordatorio_estado, 'error');
    assert.equal(f.recordatorio_intentos, 1);
    assert.equal(f.recordatorio_error, 'Kapso respondió 500');
    assert.ok(logs.length > 0);
    fallar = false;
    await r.revisar();
    f = t.fila(id);
    assert.equal(f.recordatorio_estado, 'enviado');
    assert.equal(f.recordatorio_msg_id, 'w2');
    assert.equal(f.recordatorio_error, null);

    // Tope de intentos
    const id2 = t.reg(turno);
    fallar = true;
    llamadas = 0;
    for (let i = 0; i < 10; i++) await r.revisar();
    assert.equal(llamadas, 6);
    assert.equal(t.fila(id2).recordatorio_intentos, 6);
  } finally { t.limpiar(); }
});

test('revisar: una fila en "enviando" no se reenvía y una excepción no sale de revisar', async () => {
  const t = nuevoDb();
  try {
    const turno = t.turno('2026-12-11', '20:00', '01:00');
    const inicio = F.epochLocal('2026-12-11', '20:00', TZ);
    const id = t.reg(turno);
    t.db.prepare("UPDATE registros SET recordatorio_estado = 'enviando' WHERE id = ?").run(id);
    let n = 0;
    const r = crearRecordatorios({ db: t.db, cfg: CFG, ahora: () => inicio - HORA, enviar: async () => { n++; return { id: 'w' }; } });
    await r.revisar();
    assert.equal(n, 0);
    // Un fallo interno se registra pero nunca sale de revisar()
    const logs = [];
    const r2 = crearRecordatorios({ db: t.db, cfg: CFG, log: (m) => logs.push(m), ahora: () => inicio - HORA, enviar: async () => ({ id: 'w' }) });
    t.db.exec('ALTER TABLE registros RENAME TO registros_x');
    await r2.revisar();
    assert.equal(logs.length, 1);
  } finally { t.limpiar(); }
});

test('turno que cruza la medianoche hacia atrás: llegada 11:45 PM', async () => {
  const t = nuevoDb();
  try {
    const turno = t.turno('2026-12-12', '00:15', '04:00');
    const inicio = F.epochLocal('2026-12-12', '00:15', TZ);
    t.reg(turno);
    const enviados = [];
    const r = crearRecordatorios({ db: t.db, cfg: CFG, ahora: () => inicio - 2 * HORA, enviar: async (p) => { enviados.push(p); return { id: 'w' }; } });
    await r.revisar();
    assert.deepEqual(enviados[0].template.components[0].parameters.map((x) => x.text), ['Ana', 'Sábado 12 de diciembre', '12:15 AM a 4:00 AM', '11:45 PM']);
  } finally { t.limpiar(); }
});

test('iniciar sin enviador registra que está desactivado', () => {
  const t = nuevoDb();
  try {
    const logs = [];
    const r = crearRecordatorios({ db: t.db, cfg: CFG, log: (m) => logs.push(m) });
    r.iniciar();
    r.detener();
    assert.deepEqual(logs, ['Recordatorios de WhatsApp desactivados (falta KAPSO_API_KEY)']);
  } finally { t.limpiar(); }
});

// ---------- API ----------
const TEMP = 'secreto-test';
const PW = 'clave-definitiva-123';
let tn = 0;
const tel = () => '305556' + String(++tn).padStart(4, '0');

async function conApp(over, fn) {
  const d = tmp();
  const app = createApp({ dataDir: d, eventoConfig: path.join(__dirname, 'fixtures', 'evento.json'), sessionSecret: 's'.repeat(32), adminPassword: TEMP, silencioso: true, kapsoApiKey: '', pausaEnvioMs: 0, ...over });
  const srv = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  const req = async (ruta, { method = 'GET', body, cookie } = {}) => {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(url + ruta, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let json = null;
    try { json = await res.json(); } catch (e) { /* sin cuerpo */ }
    return { status: res.status, json, headers: res.headers };
  };
  const admin = async () => {
    const t = await req('/api/admin/login', { method: 'POST', body: { password: TEMP } });
    const tmpC = t.headers.get('set-cookie').split(';')[0];
    const c = await req('/api/admin/password', { method: 'POST', cookie: tmpC, body: { actual: TEMP, nueva: PW } });
    return c.headers.get('set-cookie').split(';')[0];
  };
  try { await fn({ req, admin, app }); } finally {
    await new Promise((ok) => srv.close(ok));
    app.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
}

const primerTurno = async (req) => (await req('/api/evento')).json.dias[0].turnos[0].id;

test('POST /api/registros guarda el opt-in de WhatsApp (por defecto no)', async () => {
  await conApp({}, async ({ req, app }) => {
    const id = await primerTurno(req);
    const base = { nombre: 'Ana', apellido: 'Pérez', genero: 'F', turnos: [id] };
    assert.equal((await req('/api/registros', { method: 'POST', body: { ...base, telefono: tel(), whatsapp: true } })).status, 201);
    assert.equal((await req('/api/registros', { method: 'POST', body: { ...base, telefono: tel(), whatsapp: false } })).status, 201);
    assert.equal((await req('/api/registros', { method: 'POST', body: { ...base, telefono: tel() } })).status, 201);
    assert.equal((await req('/api/registros', { method: 'POST', body: { ...base, telefono: tel(), whatsapp: 'true' } })).status, 201);
    const v = app.locals.db.prepare('SELECT whatsapp_optin FROM registros ORDER BY id').all().map((x) => x.whatsapp_optin);
    assert.deepEqual(v, [1, 0, 0, 0]);
  });
});

test('admin WhatsApp: estado, recordatorio manual, prueba y reseteo al cambiar de turno', async () => {
  const enviados = [];
  await conApp({ enviarWhatsApp: async (p) => { enviados.push(p); return { id: 'wamid.T' + enviados.length }; }, kapsoApiKey: '' }, async ({ req, admin }) => {
    assert.equal((await req('/api/admin/whatsapp/estado')).status, 401);
    const ck = await admin();
    const turnos = (await req('/api/evento')).json.dias[0].turnos;
    const crear = await req('/api/admin/registros', { method: 'POST', cookie: ck, body: { nombre: 'Luis Pablo', apellido: 'Gómez', telefono: '3055550123', turno_id: turnos[0].id, whatsapp: true } });
    assert.equal(crear.status, 201);
    const sinOptin = await req('/api/admin/registros', { method: 'POST', cookie: ck, body: { nombre: 'Eva', apellido: 'Ruiz', telefono: '3055550124', turno_id: turnos[0].id } });

    let est = (await req('/api/admin/whatsapp/estado', { cookie: ck })).json;
    assert.deepEqual(est, { activo: true, plantilla: 'recordatorio_evento', phone_number_id: est.phone_number_id, pendientes: 1, enviados: 0, errores: 0 });
    assert.equal(typeof est.phone_number_id, 'string');

    const lista = (await req('/api/admin/registros', { cookie: ck })).json.registros;
    const luis = lista.find((x) => x.nombre === 'Luis Pablo');
    assert.equal(luis.whatsapp, true);
    assert.equal(luis.recordatorio, 'pendiente');
    assert.equal(lista.find((x) => x.nombre === 'Eva').recordatorio, null);

    // Manual
    assert.equal((await req(`/api/admin/registros/${luis.id}/recordatorio`, { method: 'POST' })).status, 401);
    const m = await req(`/api/admin/registros/${luis.id}/recordatorio`, { method: 'POST', cookie: ck });
    assert.equal(m.status, 200);
    assert.equal(enviados.length, 1);
    assert.equal(enviados[0].to, '+13055550123');
    assert.equal(enviados[0].template.components[0].parameters[0].text, 'Luis');
    assert.equal((await req(`/api/admin/registros/${luis.id}/recordatorio`, { method: 'POST', cookie: ck })).status, 200); // se puede reenviar
    assert.equal(enviados.length, 2);
    assert.equal((await req(`/api/admin/registros/${sinOptin.json.id}/recordatorio`, { method: 'POST', cookie: ck })).status, 409);
    assert.equal((await req('/api/admin/registros/99999/recordatorio', { method: 'POST', cookie: ck })).status, 404);
    est = (await req('/api/admin/whatsapp/estado', { cookie: ck })).json;
    assert.equal(est.enviados, 1);
    assert.equal(est.pendientes, 0);

    // Cambiar de turno reinicia el recordatorio
    const put = await req(`/api/admin/registros/${luis.id}`, { method: 'PUT', cookie: ck, body: { nombre: 'Luis Pablo', apellido: 'Gómez', telefono: '3055550123', turno_id: turnos[1].id } });
    assert.equal(put.status, 200);
    const tras = (await req('/api/admin/registros', { cookie: ck })).json.registros.find((x) => x.id === luis.id);
    assert.equal(tras.recordatorio, 'pendiente');
    assert.equal(tras.whatsapp, true); // sin campo whatsapp en el PUT se conserva

    // Prueba
    assert.equal((await req('/api/admin/whatsapp/prueba', { method: 'POST', cookie: ck, body: { telefono: '123' } })).status, 400);
    assert.equal(enviados.length, 2);
    const pr = await req('/api/admin/whatsapp/prueba', { method: 'POST', cookie: ck, body: { telefono: '(786)-555-0199' } });
    assert.equal(pr.status, 200);
    assert.equal(enviados.length, 3);
    assert.equal(enviados[2].to, '+17865550199');
    assert.equal(enviados[2].template.components[0].parameters[0].text, 'Prueba');
  });
});

test('admin WhatsApp: desactivado sin KAPSO_API_KEY y errores de envío en español', async () => {
  await conApp({}, async ({ req, admin }) => {
    const ck = await admin();
    const est = (await req('/api/admin/whatsapp/estado', { cookie: ck })).json;
    assert.equal(est.activo, false);
    assert.ok(!JSON.stringify(est).toLowerCase().includes('key'));
    const pr = await req('/api/admin/whatsapp/prueba', { method: 'POST', cookie: ck, body: { telefono: '3055550123' } });
    assert.equal(pr.status, 503);
    assert.match(pr.json.error, /desactivados/);
  });
  await conApp({ enviarWhatsApp: async () => { throw new Error('Kapso respondió 400: plantilla'); } }, async ({ req, admin }) => {
    const ck = await admin();
    const pr = await req('/api/admin/whatsapp/prueba', { method: 'POST', cookie: ck, body: { telefono: '3055550123' } });
    assert.equal(pr.status, 502);
    assert.match(pr.json.error, /No se pudo enviar/);
  });
});

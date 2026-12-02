'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');
const { resetAdmin } = require('../scripts/reset-admin');

const PW = 'clave-definitiva-123';
const TEMP = 'secreto-test';
let n = 0;
const tel = () => '305555' + String(++n).padStart(4, '0');

// Levanta una app aislada (su propio DATA_DIR temporal) y permite reiniciarla sobre el mismo directorio.
async function conServidor(over, fn) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ibrahim-x-'));
  const make = (o) => createApp({ dataDir: d, eventoConfig: path.join(__dirname, 'fixtures', 'evento.json'), sessionSecret: 's'.repeat(32), adminPassword: TEMP, silencioso: true, ...o });
  const abrir = (ap) => new Promise((ok) => { const s = ap.listen(0, '127.0.0.1', () => ok({ s, url: `http://127.0.0.1:${s.address().port}` })); });
  let a = make(over);
  let srv = await abrir(a);
  const ctx = {
    dir: d,
    get app() { return a; },
    req: async (ruta, { method = 'GET', body, cookie, raw } = {}) => {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (cookie) headers.Cookie = cookie;
      const res = await fetch(srv.url + ruta, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      if (raw) { const buf = Buffer.from(await res.arrayBuffer()); return { status: res.status, headers: res.headers, buf, texto: buf.toString('utf8') }; }
      let json = null;
      try { json = await res.json(); } catch (e) { /* sin cuerpo */ }
      return { status: res.status, json, headers: res.headers };
    },
    // Inicia sesión como administrador definitivo (cambia la temporal la primera vez).
    admin: async () => {
      if (a.locals.tempPassword) {
        const t = await ctx.req('/api/admin/login', { method: 'POST', body: { password: TEMP } });
        const tmp = t.headers.get('set-cookie').split(';')[0];
        const c = await ctx.req('/api/admin/password', { method: 'POST', cookie: tmp, body: { actual: TEMP, nueva: PW } });
        assert.equal(c.status, 200);
        return c.headers.get('set-cookie').split(';')[0];
      }
      const r = await ctx.req('/api/admin/login', { method: 'POST', body: { password: PW } });
      assert.equal(r.status, 200);
      return r.headers.get('set-cookie').split(';')[0];
    },
    reg: (turnos, extra = {}) => ctx.req('/api/registros', { method: 'POST', body: { nombre: 'Ana', apellido: 'Pérez', telefono: tel(), genero: 'F', turnos, ...extra } }),
    detener: async () => { await new Promise((ok) => srv.s.close(ok)); a.close(); },
    iniciar: async (o2) => { a = make(o2); srv = await abrir(a); },
  };
  try { await fn(ctx); } finally {
    await new Promise((ok) => srv.s.close(ok));
    a.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
}

const sinCupoTurno = async (ctx, cookie, cupo = 1) => {
  const r = await ctx.req('/api/admin/turnos', { method: 'POST', cookie, body: { fecha: '2027-02-01', nombre: 'Mini', inicio: '10:00', fin: '11:00', cupo } });
  assert.equal(r.status, 201);
  return r.json.turno.id;
};

test('GET /api/evento tiene la forma esperada', async () => {
  await conServidor({}, async (c) => {
    const r = await c.req('/api/evento');
    assert.equal(r.status, 200);
    assert.equal(r.json.organizacion, 'Ibrahim');
    assert.equal(r.json.titulo, 'Registro de servidores');
    assert.deepEqual(r.json.subtitulo, ['Evento especial.', 'Elige el día y el turno en que puedes servir.']);
    assert.equal(r.json.fechas_texto, 'Fechas por confirmar');
    assert.equal(r.json.dias.length, 2);
    assert.equal(r.json.dias[0].fecha, '2027-01-15');
    assert.equal(r.json.dias[0].fecha_texto, 'Viernes 15 de enero');
    assert.equal(r.json.dias[1].turnos.length, 3);
    const t = r.json.dias[0].turnos[0];
    assert.equal(t.nombre, 'Turno 1');
    assert.equal(t.horario, '4:00 PM a 7:00 PM');
    assert.equal(t.cupo, 10);
    assert.equal(t.ocupados, 0);
    assert.equal(t.disponibles, 10);
    assert.ok(Number.isInteger(t.id));
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(r.headers.get('content-security-policy'));
  });
});

test('healthz', async () => {
  await conServidor({}, async (c) => {
    const r = await c.req('/healthz', { raw: true });
    assert.equal(r.status, 200);
    assert.equal(r.texto, 'ok');
  });
});

test('registro exitoso en dos turnos', async () => {
  await conServidor({}, async (c) => {
    const ev = (await c.req('/api/evento')).json;
    const ids = [ev.dias[0].turnos[0].id, ev.dias[1].turnos[2].id];
    const r = await c.reg(ids, { telefono: '(305)-555-0123' });
    assert.equal(r.status, 201);
    assert.equal(r.json.registrados.length, 2);
    assert.equal(r.json.registrados[0].fecha_texto, 'Viernes 15 de enero');
    assert.equal(r.json.registrados[1].horario, '4:00 PM a 8:00 PM');
    const ev2 = (await c.req('/api/evento')).json;
    assert.equal(ev2.dias[0].turnos[0].ocupados, 1);
    assert.equal(ev2.dias[0].turnos[0].disponibles, 9);
    assert.equal(ev2.dias[1].turnos[2].disponibles, 7);
  });
});

test('turno lleno se rechaza y no inserta nada (todo o nada)', async () => {
  await conServidor({}, async (c) => {
    const ck = await c.admin();
    const lleno = await sinCupoTurno(c, ck, 1);
    const libre = (await c.req('/api/evento')).json.dias[0].turnos[0].id;
    assert.equal((await c.reg([lleno])).status, 201);
    const r = await c.reg([libre, lleno]);
    assert.equal(r.status, 409);
    assert.match(r.json.error, /"Mini"/);
    assert.match(r.json.error, /completo/);
    assert.equal(r.json.errores[0].motivo, 'lleno');
    const ev = (await c.req('/api/evento')).json;
    const mini = ev.dias.find((d) => d.fecha === '2027-02-01').turnos[0];
    assert.equal(mini.disponibles, 0);
    assert.equal(ev.dias[0].turnos[0].ocupados, 0); // el libre no se registró
  });
});

test('capacidad bajo concurrencia: nunca se excede el cupo', async () => {
  await conServidor({}, async (c) => {
    const ck = await c.admin();
    const id = await sinCupoTurno(c, ck, 3);
    const rs = await Promise.all(Array.from({ length: 8 }, () => c.reg([id])));
    assert.equal(rs.filter((r) => r.status === 201).length, 3);
    assert.equal(rs.filter((r) => r.status === 409).length, 5);
  });
});

test('teléfono: formatos aceptados se guardan como (305)-555-0123', async () => {
  await conServidor({}, async (c) => {
    const ck = await c.admin();
    const turnos = (await c.req('/api/evento')).json.dias.flatMap((d) => d.turnos);
    const formatos = ['(305)-555-0123', '305 555 0123', '+1 305 555 0123', '13055550123'];
    for (let i = 0; i < formatos.length; i++) {
      const r = await c.reg([turnos[i].id], { telefono: formatos[i] });
      assert.equal(r.status, 201, formatos[i]);
    }
    const todos = (await c.req('/api/admin/registros', { cookie: ck })).json.registros;
    assert.equal(todos.length, 4);
    for (const r of todos) assert.equal(r.telefono, '(305)-555-0123');
  });
});

test('mismo teléfono en el mismo turno se rechaza', async () => {
  await conServidor({}, async (c) => {
    const id = (await c.req('/api/evento')).json.dias[0].turnos[1].id;
    assert.equal((await c.reg([id], { telefono: '3055550001' })).status, 201);
    const r = await c.reg([id], { telefono: '+1 (305)-555-0001', nombre: 'Otra' });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /ya está registrado/);
    assert.match(r.json.error, /Turno 2/);
    assert.equal(r.json.errores[0].motivo, 'duplicado');
  });
});

test('errores de validación', async () => {
  await conServidor({}, async (c) => {
    const id = (await c.req('/api/evento')).json.dias[0].turnos[0].id;
    const base = { nombre: 'Ana', apellido: 'Pérez', telefono: '3055559999', genero: 'F', turnos: [id] };
    const casos = [
      [{ nombre: '' }, /nombre/],
      [{ nombre: 'x'.repeat(61) }, /nombre/],
      [{ apellido: '  ' }, /apellido/],
      [{ telefono: '12345' }, /10 dígitos/],
      [{ telefono: '1'.repeat(16) }, /10 dígitos|símbolos/],
      [{ telefono: '105-555-0123' }, /0 ni 1/],
      [{ telefono: '005-555-0123' }, /0 ni 1/],
      [{ telefono: '305555012' }, /10 dígitos/],
      [{ telefono: '305555012345' }, /10 dígitos/],
      [{ telefono: 'abcdefghijk' }, /números/],
      [{ genero: undefined }, /Elige tu género/],
      [{ genero: 'X' }, /Género inválido/],
      [{ turnos: [] }, /1 y 20/],
      [{ turnos: 'a' }, /1 y 20/],
      [{ turnos: Array.from({ length: 21 }, (_, i) => i + 1) }, /1 y 20/],
      [{ turnos: ['x'] }, /inválidos/],
    ];
    for (const [cambio, re] of casos) {
      const r = await c.req('/api/registros', { method: 'POST', body: { ...base, ...cambio } });
      assert.equal(r.status, 400, JSON.stringify(cambio));
      assert.match(r.json.error, re, JSON.stringify(cambio));
    }
    const noExiste = await c.req('/api/registros', { method: 'POST', body: { ...base, turnos: [99999] } });
    assert.equal(noExiste.status, 409);
    assert.equal(noExiste.json.errores[0].motivo, 'no_existe');
    assert.equal((await c.req('/api/registros', { method: 'POST', body: base })).status, 201);
  });
});

test('límite de intentos de registro (429)', async () => {
  await conServidor({ limiteRegistros: 3 }, async (c) => {
    for (let i = 0; i < 3; i++) assert.equal((await c.req('/api/registros', { method: 'POST', body: {} })).status, 400);
    const r = await c.req('/api/registros', { method: 'POST', body: {} });
    assert.equal(r.status, 429);
    assert.ok(r.headers.get('retry-after'));
  });
});

test('admin: sin sesión 401; login con temporal obliga a cambiar la clave', async () => {
  await conServidor({}, async (c) => {
    assert.equal((await c.req('/api/admin/registros')).status, 401);
    assert.equal((await c.req('/api/admin/login', { method: 'POST', body: { password: 'mala' } })).status, 401);
    const l = await c.req('/api/admin/login', { method: 'POST', body: { password: TEMP } });
    assert.equal(l.status, 200);
    const set = l.headers.get('set-cookie');
    assert.match(set, /HttpOnly/i);
    assert.match(set, /SameSite=Strict/i);
    const tmp = set.split(';')[0];
    const me = await c.req('/api/admin/me', { cookie: tmp });
    assert.deepEqual(me.json, { admin: true, debeCambiar: true });
    const bloq = await c.req('/api/admin/registros', { cookie: tmp });
    assert.equal(bloq.status, 403);
    assert.equal(bloq.json.motivo, 'debe_cambiar');
    // Contraseñas inválidas
    const corta = await c.req('/api/admin/password', { method: 'POST', cookie: tmp, body: { actual: TEMP, nueva: 'corta' } });
    assert.equal(corta.status, 400);
    const igual = await c.req('/api/admin/password', { method: 'POST', cookie: tmp, body: { actual: TEMP, nueva: TEMP + '12345' } });
    assert.equal(igual.status, 200);
    const perm = igual.headers.get('set-cookie').split(';')[0];
    assert.equal((await c.req('/api/admin/registros', { cookie: perm })).status, 200);
    // La sesión temporal anterior ya no vale y la temporal tampoco inicia sesión.
    assert.equal((await c.req('/api/admin/me', { cookie: tmp })).json.admin, false);
    assert.equal((await c.req('/api/admin/login', { method: 'POST', body: { password: TEMP } })).status, 401);
    const lg = await c.req('/api/admin/logout', { method: 'POST', cookie: perm });
    assert.equal(lg.status, 200);
  });
});

test('reset-admin devuelve a contraseña temporal y la clave se persiste hasheada', async () => {
  await conServidor({}, async (c) => {
    await c.admin();
    const hash = c.app.locals.db.prepare("SELECT valor FROM ajustes WHERE clave = 'admin_hash'").get().valor;
    assert.match(hash, /^scrypt\$/);
    assert.ok(!hash.includes(PW));
    await c.detener();
    resetAdmin(c.dir);
    await c.iniciar({});
    assert.ok(c.app.locals.tempPassword);
    const l = await c.req('/api/admin/login', { method: 'POST', body: { password: PW } });
    assert.equal(l.status, 401);
    const t = await c.req('/api/admin/login', { method: 'POST', body: { password: TEMP } });
    assert.equal(t.status, 200);
    assert.equal((await c.req('/api/admin/me', { cookie: t.headers.get('set-cookie').split(';')[0] })).json.debeCambiar, true);
  });
});

test('sin ADMIN_PASSWORD se genera una temporal aleatoria', async () => {
  await conServidor({ adminPassword: '' }, async (c) => {
    const t = c.app.locals.tempPassword;
    assert.ok(t && t.length >= 12);
    const l = await c.req('/api/admin/login', { method: 'POST', body: { password: t } });
    assert.equal(l.status, 200);
  });
});

test('admin: CRUD de turnos, cupo mínimo y borrado con registros (409)', async () => {
  await conServidor({}, async (c) => {
    const ck = await c.admin();
    const nuevo = { fecha: '2027-03-05', nombre: 'Noche', inicio: '22:00', fin: '01:00', cupo: 4 };
    const cr = await c.req('/api/admin/turnos', { method: 'POST', cookie: ck, body: nuevo });
    assert.equal(cr.status, 201);
    assert.equal(cr.json.turno.horario, '10:00 PM a 1:00 AM (día siguiente)');
    assert.equal(cr.json.turno.fecha_texto, 'Viernes 5 de marzo');
    const id = cr.json.turno.id;

    for (const mala of [{ fecha: '2027-13-01' }, { nombre: '' }, { inicio: '25:00' }, { fin: '22:00' }, { cupo: 0 }, { cupo: 'x' }]) {
      const r = await c.req('/api/admin/turnos', { method: 'POST', cookie: ck, body: { ...nuevo, ...mala } });
      assert.equal(r.status, 400, JSON.stringify(mala));
    }

    const lista = await c.req('/api/admin/turnos', { cookie: ck });
    assert.equal(lista.json.turnos.length, 6);

    assert.equal((await c.reg([id])).status, 201);
    assert.equal((await c.reg([id])).status, 201);

    const bajo = await c.req(`/api/admin/turnos/${id}`, { method: 'PUT', cookie: ck, body: { ...nuevo, cupo: 1 } });
    assert.equal(bajo.status, 409);
    assert.match(bajo.json.error, /\(2\)/);
    const ok = await c.req(`/api/admin/turnos/${id}`, { method: 'PUT', cookie: ck, body: { ...nuevo, nombre: 'Noche 2', cupo: 2 } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.turno.nombre, 'Noche 2');
    assert.equal(ok.json.turno.cupo, 2);

    const noBorra = await c.req(`/api/admin/turnos/${id}`, { method: 'DELETE', cookie: ck });
    assert.equal(noBorra.status, 409);

    const regs = (await c.req('/api/admin/registros', { cookie: ck })).json.registros.filter((r) => r.turno_id === id);
    assert.equal(regs.length, 2);
    for (const r of regs) assert.equal((await c.req(`/api/admin/registros/${r.id}`, { method: 'DELETE', cookie: ck })).status, 200);
    assert.equal((await c.req(`/api/admin/turnos/${id}`, { method: 'DELETE', cookie: ck })).status, 200);
    assert.equal((await c.req(`/api/admin/turnos/${id}`, { method: 'DELETE', cookie: ck })).status, 404);
    assert.equal((await c.req('/api/admin/turnos/99999', { method: 'PUT', cookie: ck, body: nuevo })).status, 404);
  });
});

test('admin: CRUD de registros y forzar cupo', async () => {
  await conServidor({}, async (c) => {
    const ck = await c.admin();
    const id = await sinCupoTurno(c, ck, 1);
    const otro = (await c.req('/api/evento')).json.dias[0].turnos[0].id;
    const body = { nombre: 'Luis', apellido: 'Gómez', telefono: '305-555-7777', turno_id: id };

    const a = await c.req('/api/admin/registros', { method: 'POST', cookie: ck, body });
    assert.equal(a.status, 201);
    const lleno = await c.req('/api/admin/registros', { method: 'POST', cookie: ck, body: { ...body, nombre: 'Eva', telefono: '3055558888' } });
    assert.equal(lleno.status, 409);
    assert.equal(lleno.json.motivo, 'lleno');
    const forz = await c.req('/api/admin/registros', { method: 'POST', cookie: ck, body: { ...body, nombre: 'Eva', telefono: '3055558888', forzar: true } });
    assert.equal(forz.status, 201);
    const dup = await c.req('/api/admin/registros', { method: 'POST', cookie: ck, body: { ...body, forzar: true } });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.motivo, 'duplicado');

    const todos = (await c.req('/api/admin/registros', { cookie: ck })).json.registros;
    assert.equal(todos.length, 2);
    assert.equal(todos[0].telefono, '(305)-555-7777');
    assert.equal(todos[0].turno_nombre, 'Mini');
    assert.equal(todos[0].fecha_texto, 'Lunes 1 de febrero');

    const regId = todos[0].id;
    const ed = await c.req(`/api/admin/registros/${regId}`, { method: 'PUT', cookie: ck, body: { ...body, nombre: 'Luisa', turno_id: otro } });
    assert.equal(ed.status, 200);
    const tras = (await c.req('/api/admin/registros', { cookie: ck })).json.registros;
    assert.ok(tras.some((r) => r.id === regId && r.nombre === 'Luisa' && r.turno_id === otro));
    assert.equal((await c.req('/api/admin/registros/99999', { method: 'PUT', cookie: ck, body })).status, 404);
    assert.equal((await c.req('/api/admin/registros/99999', { method: 'DELETE', cookie: ck })).status, 404);
    assert.equal((await c.req(`/api/admin/registros/${regId}`, { method: 'DELETE', cookie: ck })).status, 200);
  });
});

test('admin: exportación CSV con BOM y escape', async () => {
  await conServidor({}, async (c) => {
    const ck = await c.admin();
    const id = (await c.req('/api/evento')).json.dias[0].turnos[0].id;
    assert.equal((await c.reg([id], { nombre: '=cmd', apellido: 'Con "comillas", coma', telefono: '3055550100' })).status, 201);
    assert.equal((await c.req('/api/admin/registros.csv', { raw: true })).status, 401);
    const r = await c.req('/api/admin/registros.csv', { cookie: ck, raw: true });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/csv; charset=utf-8/);
    assert.match(r.headers.get('content-disposition'), /attachment/);
    assert.deepEqual([...r.buf.subarray(0, 3)], [0xef, 0xbb, 0xbf]); // BOM UTF-8
    const lineas = r.texto.replace(/^﻿/, '').trim().split('\r\n');
    assert.equal(lineas[0], 'Fecha,Dia,Turno,Horario,Nombre,Apellido,Genero,Telefono,Registrado,WhatsApp,Recordatorio');
    assert.equal(lineas.length, 2);
    assert.ok(lineas[1].startsWith('"2027-01-15","Viernes 15 de enero","Turno 1","4:00 PM a 7:00 PM"'));
    assert.ok(lineas[1].includes('"\'=cmd"'));
    assert.ok(lineas[1].includes('"Con ""comillas"", coma"'));
    assert.ok(lineas[1].includes('"Femenino","(305)-555-0100"'));
    assert.ok(lineas[1].endsWith(',"No",""'));
  });
});

test('admin: organización vacía es válida', async () => {
  await conServidor({}, async (c) => {
    const ck = await c.admin();
    const r = await c.req('/api/admin/evento', { method: 'PUT', cookie: ck, body: { organizacion: '', titulo: 'Fiesta', subtitulo: ['A'], fechas_texto: '' } });
    assert.equal(r.status, 200);
    assert.equal((await c.req('/api/evento')).json.organizacion, '');
  });
});

test('index.html referencia el banner y ya no el logo', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /<img[^>]+src="\/banner-guadalupe\.webp"/);
  assert.ok(!/\/logo\.png/.test(html));
  assert.ok(!/ibrahim/i.test(html));
});

test('admin: editar textos del evento', async () => {
  await conServidor({}, async (c) => {
    const ck = await c.admin();
    const ok = await c.req('/api/admin/evento', {
      method: 'PUT', cookie: ck,
      body: { organizacion: 'Org X', titulo: 'Nuevo título', subtitulo: 'Línea 1\nLínea 2\n\n', fechas_texto: '15 y 16 de enero' },
    });
    assert.equal(ok.status, 200);
    const ev = (await c.req('/api/evento')).json;
    assert.equal(ev.organizacion, 'Org X');
    assert.equal(ev.titulo, 'Nuevo título');
    assert.deepEqual(ev.subtitulo, ['Línea 1', 'Línea 2']);
    assert.equal(ev.fechas_texto, '15 y 16 de enero');
    const mal = await c.req('/api/admin/evento', { method: 'PUT', cookie: ck, body: { organizacion: 'X', titulo: '', subtitulo: [], fechas_texto: '' } });
    assert.equal(mal.status, 400);
    assert.equal((await c.req('/api/admin/evento', { method: 'PUT', body: {} })).status, 401);
  });
});

test('EVENTO_CONFIG alternativo y turno que cruza medianoche se muestran bien', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ibrahim-cfg-'));
  const cfg = path.join(d, 'otro.json');
  fs.writeFileSync(cfg, JSON.stringify({
    organizacion: 'Otra', titulo: 'T', subtitulo: ['a'], fechas_texto: 'f',
    turnos: [{ fecha: '2027-05-07', nombre: 'Vigilia', inicio: '22:00', fin: '01:00', cupo: 5 }],
  }));
  try {
    await conServidor({ eventoConfig: cfg }, async (c) => {
      const ev = (await c.req('/api/evento')).json;
      assert.equal(ev.organizacion, 'Otra');
      assert.equal(ev.dias.length, 1);
      assert.equal(ev.dias[0].turnos[0].horario, '10:00 PM a 1:00 AM (día siguiente)');
      assert.equal(ev.dias[0].turnos[0].cruza_medianoche, true);
    });
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('estáticos: index con footer Curiosity Logic y sin scripts en línea', async () => {
  await conServidor({}, async (c) => {
    const r = await c.req('/', { raw: true });
    assert.equal(r.status, 200);
    assert.match(r.texto, /class="cl-footer"/);
    assert.match(r.texto, /Aplicación diseñada por Curiosity Logic LLC/);
    assert.match(r.texto, /App designed by Curiosity Logic LLC/);
    assert.ok(!/<script(?![^>]*\bsrc=)/.test(r.texto));
    assert.equal((await c.req('/api/no-existe')).status, 404);
  });
});

test('género: se guarda al registrarse y el admin lo cambia para todas las inscripciones de ese celular', async () => {
  await conServidor({}, async (c) => {
    const ck = await c.admin();
    const ids = (await c.req('/api/evento')).json.dias.flatMap((d) => d.turnos.map((t) => t.id));
    assert.equal((await c.reg([ids[0], ids[1]], { telefono: '3055550111', genero: 'M' })).status, 201);
    let regs = (await c.req('/api/admin/registros', { cookie: ck })).json.registros;
    assert.deepEqual(regs.map((r) => r.genero), ['M', 'M']);
    // Inscripciones anteriores a este cambio no tienen género
    c.app.locals.db.prepare('UPDATE registros SET genero = NULL').run();
    regs = (await c.req('/api/admin/registros', { cookie: ck })).json.registros;
    assert.deepEqual(regs.map((r) => r.genero), [null, null]);
    const ruta = '/api/admin/registros/' + regs[0].id + '/genero';
    assert.equal((await c.req(ruta, { method: 'PUT', body: { genero: 'F' } })).status, 401);
    assert.equal((await c.req(ruta, { method: 'PUT', cookie: ck, body: { genero: 'X' } })).status, 400);
    assert.equal((await c.req('/api/admin/registros/99999/genero', { method: 'PUT', cookie: ck, body: { genero: 'F' } })).status, 404);
    const ok = await c.req(ruta, { method: 'PUT', cookie: ck, body: { genero: 'F' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.actualizados, 2);
    regs = (await c.req('/api/admin/registros', { cookie: ck })).json.registros;
    assert.deepEqual(regs.map((r) => r.genero), ['F', 'F']);
    // Editar sin enviar género lo conserva; enviar '' lo deja sin indicar
    const r0 = regs[0];
    const body = { nombre: r0.nombre, apellido: r0.apellido, telefono: r0.telefono, turno_id: r0.turno_id };
    const rutaEd = '/api/admin/registros/' + r0.id;
    const generoDe = async () => (await c.req('/api/admin/registros', { cookie: ck })).json.registros.find((r) => r.id === r0.id).genero;
    assert.equal((await c.req(rutaEd, { method: 'PUT', cookie: ck, body })).status, 200);
    assert.equal(await generoDe(), 'F');
    assert.equal((await c.req(rutaEd, { method: 'PUT', cookie: ck, body: { ...body, genero: 'M' } })).status, 200);
    assert.equal(await generoDe(), 'M');
    assert.equal((await c.req(rutaEd, { method: 'PUT', cookie: ck, body: { ...body, genero: '' } })).status, 200);
    assert.equal(await generoDe(), null);
    // El admin puede agregar sin género
    assert.equal((await c.req('/api/admin/registros', { method: 'POST', cookie: ck, body: { nombre: 'Luis', apellido: 'Gil', telefono: '3055550222', turno_id: ids[2] } })).status, 201);
  });
});

test('index.html: campo Género con Masculino y Femenino junto al teléfono', async () => {
  await conServidor({}, async (c) => {
    const t = (await c.req('/', { raw: true })).texto;
    assert.match(t, /name="genero" value="M"[^>]*>\s*<span>Masculino<\/span>/);
    assert.match(t, /name="genero" value="F"[^>]*>\s*<span>Femenino<\/span>/);
    assert.match(t, /name="reg-genero" value="M"/);
  });
});

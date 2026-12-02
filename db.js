'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { validarTurno } = require('./lib/turnos');

function abrirDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new Database(path.join(dataDir, 'ibrahim.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS evento (
      clave TEXT PRIMARY KEY,
      valor TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS turnos (
      id INTEGER PRIMARY KEY,
      fecha TEXT NOT NULL,
      nombre TEXT NOT NULL,
      inicio TEXT NOT NULL,
      fin TEXT NOT NULL,
      cupo INTEGER NOT NULL,
      orden INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_turnos_fecha ON turnos (fecha, orden);
    CREATE TABLE IF NOT EXISTS registros (
      id INTEGER PRIMARY KEY,
      turno_id INTEGER NOT NULL REFERENCES turnos(id) ON DELETE RESTRICT,
      nombre TEXT NOT NULL,
      apellido TEXT NOT NULL,
      telefono TEXT NOT NULL,
      telefono_digits TEXT NOT NULL,
      creado INTEGER NOT NULL,
      UNIQUE (turno_id, telefono_digits)
    );
    CREATE TABLE IF NOT EXISTS ajustes (
      clave TEXT PRIMARY KEY,
      valor TEXT NOT NULL
    );
  `);
  migrar(db);
  return db;
}

// Agrega columnas nuevas a bases de datos existentes (sin perder filas).
function migrar(db) {
  const existentes = new Set(db.prepare('PRAGMA table_info(registros)').all().map((c) => c.name));
  const nuevas = [
    ['whatsapp_optin', 'INTEGER NOT NULL DEFAULT 0'],
    ['recordatorio_estado', 'TEXT'],
    ['recordatorio_intentos', 'INTEGER NOT NULL DEFAULT 0'],
    ['recordatorio_enviado_en', 'INTEGER'],
    ['recordatorio_msg_id', 'TEXT'],
    ['recordatorio_error', 'TEXT'],
    ['genero', 'TEXT'],
  ];
  for (const [nombre, def] of nuevas) {
    if (!existentes.has(nombre)) db.exec(`ALTER TABLE registros ADD COLUMN ${nombre} ${def}`);
  }
}

// Siembra textos y turnos desde el JSON solo si la tabla turnos está vacía y nunca se sembró antes
// (así, si el administrador borra todos los turnos a propósito, no reaparecen al reiniciar).
function sembrar(db, rutaConfig, log = () => {}) {
  const n = db.prepare('SELECT COUNT(*) AS n FROM turnos').get().n;
  if (n > 0) return false;
  if (db.prepare("SELECT 1 FROM ajustes WHERE clave = 'sembrado'").get()) return false;
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(rutaConfig, 'utf8'));
  } catch (e) {
    log(`ADVERTENCIA: no se pudo leer la configuración del evento (${rutaConfig}): ${e.message}`);
    return false;
  }
  const lista = Array.isArray(cfg.turnos) ? cfg.turnos : [];
  const validos = [];
  for (const t of lista) {
    const v = validarTurno(t);
    if (v.error) { log(`ADVERTENCIA: turno omitido en la configuración (${v.error})`); continue; }
    validos.push(v.valor);
  }
  const subt = Array.isArray(cfg.subtitulo) ? cfg.subtitulo : (typeof cfg.subtitulo === 'string' ? [cfg.subtitulo] : []);
  const textos = {
    organizacion: String(cfg.organizacion || ''),
    titulo: String(cfg.titulo || 'Registro de servidores'),
    subtitulo: subt.map(String).join('\n'),
    fechas_texto: String(cfg.fechas_texto || ''),
  };
  db.transaction(() => {
    const ev = db.prepare('INSERT INTO evento (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor');
    for (const [k, v] of Object.entries(textos)) ev.run(k, v);
    const ins = db.prepare('INSERT INTO turnos (fecha, nombre, inicio, fin, cupo, orden) VALUES (?, ?, ?, ?, ?, ?)');
    const ordenes = {};
    for (const t of validos) {
      ordenes[t.fecha] = (ordenes[t.fecha] || 0) + 1;
      ins.run(t.fecha, t.nombre, t.inicio, t.fin, t.cupo, ordenes[t.fecha]);
    }
    db.prepare("INSERT INTO ajustes (clave, valor) VALUES ('sembrado', '1') ON CONFLICT(clave) DO NOTHING").run();
  })();
  return true;
}

module.exports = { abrirDb, sembrar };

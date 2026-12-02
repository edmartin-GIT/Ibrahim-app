'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { abrirDb, sembrar } = require('../db');

const CONFIG = path.join(__dirname, '..', 'config', 'evento.json');

test('siembra turnos y textos solo una vez', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ibrahim-db-'));
  const db = abrirDb(d);
  try {
    assert.equal(sembrar(db, CONFIG), true);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM turnos').get().n, 5);
    assert.equal(db.prepare("SELECT valor FROM evento WHERE clave = 'organizacion'").get().valor, 'Ibrahim');
    assert.equal(sembrar(db, CONFIG), false);
    // Aunque se vacíen los turnos, no se vuelve a sembrar.
    db.prepare('DELETE FROM turnos').run();
    assert.equal(sembrar(db, CONFIG), false);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM turnos').get().n, 0);
  } finally {
    db.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('config inexistente no rompe', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ibrahim-db-'));
  const db = abrirDb(d);
  try {
    assert.equal(sembrar(db, path.join(d, 'no-existe.json')), false);
  } finally {
    db.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('la clave foránea impide borrar un turno con registros', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ibrahim-db-'));
  const db = abrirDb(d);
  try {
    sembrar(db, CONFIG);
    const t = db.prepare('SELECT id FROM turnos LIMIT 1').get();
    db.prepare("INSERT INTO registros (turno_id, nombre, apellido, telefono, telefono_digits, creado) VALUES (?, 'A', 'B', '1', '3055550000', 1)").run(t.id);
    assert.throws(() => db.prepare('DELETE FROM turnos WHERE id = ?').run(t.id), /FOREIGN KEY/);
  } finally {
    db.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

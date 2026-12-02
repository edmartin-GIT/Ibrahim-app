'use strict';
// Recuperación de acceso: quita la contraseña de administrador guardada.
// Tras reiniciar la app volverá a usarse una contraseña temporal.
const path = require('node:path');
const { abrirDb } = require('../db');

function resetAdmin(dataDir) {
  const db = abrirDb(dataDir);
  try {
    db.transaction(() => {
      db.prepare('DELETE FROM ajustes WHERE clave = ?').run('admin_hash');
      const r = db.prepare('SELECT valor FROM ajustes WHERE clave = ?').get('admin_version');
      const v = (r ? parseInt(r.valor, 10) || 1 : 1) + 1;
      db.prepare('INSERT INTO ajustes (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor')
        .run('admin_version', String(v));
    })();
  } finally {
    db.close();
  }
}

module.exports = { resetAdmin };

if (require.main === module) {
  const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  resetAdmin(dataDir);
  console.log('Contraseña de administrador restablecida.');
  console.log('Reinicia la aplicación para aplicar el cambio:  docker compose restart ibrahim');
  console.log('Luego lee la nueva contraseña temporal con:     docker compose logs ibrahim');
  console.log('(si ADMIN_PASSWORD está definida en .env, esa será la contraseña temporal).');
  console.log('Al iniciar sesión se te pedirá crear una contraseña nueva.');
}

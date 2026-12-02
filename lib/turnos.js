'use strict';
const F = require('./fechas');

// Valida un turno {fecha, nombre, inicio, fin, cupo}. Devuelve {error} o {valor}.
function validarTurno(b) {
  if (!b || typeof b !== 'object') return { error: 'Solicitud inválida.' };
  if (!F.esFecha(b.fecha)) return { error: 'La fecha del turno no es válida (AAAA-MM-DD).' };
  const nombre = typeof b.nombre === 'string' ? b.nombre.trim() : '';
  if (nombre.length < 1 || nombre.length > 60) return { error: 'El nombre del turno debe tener entre 1 y 60 caracteres.' };
  if (!F.esHora(b.inicio) || !F.esHora(b.fin)) return { error: 'La hora de inicio y fin deben tener formato HH:MM.' };
  if (b.inicio === b.fin) return { error: 'La hora de inicio y fin no pueden ser iguales.' };
  const cupo = typeof b.cupo === 'string' && /^\d+$/.test(b.cupo) ? Number(b.cupo) : b.cupo;
  if (!Number.isInteger(cupo) || cupo < 1 || cupo > 1000) return { error: 'El cupo debe ser un número entero entre 1 y 1000.' };
  return { valor: { fecha: b.fecha, nombre, inicio: b.inicio, fin: b.fin, cupo } };
}

module.exports = { validarTurno };

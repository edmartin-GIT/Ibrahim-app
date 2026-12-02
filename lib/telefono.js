'use strict';

// Teléfono de EE. UU.: 10 dígitos, el primero entre 2 y 9. Formato "(305)-555-0123".
function normalizarTelefono(entrada) {
  const tel = typeof entrada === 'string' ? entrada.trim() : '';
  if (tel.length > 30 || !/^[\d\s()+.\-]*$/.test(tel)) {
    return { error: 'El teléfono solo puede contener números y los símbolos + - ( ).' };
  }
  let d = tel.replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  if (d.length !== 10) return { error: 'El teléfono debe tener exactamente 10 dígitos, ej. (305)-555-0123.' };
  if (d[0] === '0' || d[0] === '1') return { error: 'El teléfono no puede empezar con 0 ni 1.' };
  return { digits: d, telefono: formatearTelefono(d) };
}

function formatearTelefono(d) {
  return `(${d.slice(0, 3)})-${d.slice(3, 6)}-${d.slice(6)}`;
}

module.exports = { normalizarTelefono, formatearTelefono };

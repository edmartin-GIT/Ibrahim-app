const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizarTelefono, formatearTelefono } = require('../lib/telefono');

test('normalizarTelefono acepta formatos comunes', () => {
  for (const e of ['(305)-555-0123', '305 555 0123', '+1 305-555-0123', '13055550123', '3055550123']) {
    const r = normalizarTelefono(e);
    assert.equal(r.telefono, '(305)-555-0123', e);
    assert.equal(r.digits, '3055550123', e);
  }
});

test('normalizarTelefono rechaza inválidos', () => {
  for (const e of ['105-555-0123', '005-555-0123', '305555012', '305555012345', 'abc', '', null, undefined]) {
    assert.ok(normalizarTelefono(e).error, String(e));
  }
});

test('formatearTelefono', () => {
  assert.equal(formatearTelefono('2125550000'), '(212)-555-0000');
});

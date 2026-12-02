'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const F = require('../lib/fechas');

test('fechaLarga en español', () => {
  assert.equal(F.fechaLarga('2027-01-15'), 'Viernes 15 de enero');
  assert.equal(F.fechaLarga('2027-01-16'), 'Sábado 16 de enero');
  assert.equal(F.fechaLarga('2026-12-11'), 'Viernes 11 de diciembre');
});

test('hora12', () => {
  assert.equal(F.hora12('16:00'), '4:00 PM');
  assert.equal(F.hora12('08:30'), '8:30 AM');
  assert.equal(F.hora12('00:00'), '12:00 AM');
  assert.equal(F.hora12('12:00'), '12:00 PM');
  assert.equal(F.hora12('23:59'), '11:59 PM');
});

test('rangoHorario normal y que cruza medianoche', () => {
  assert.equal(F.cruzaMedianoche('16:00', '19:00'), false);
  assert.equal(F.rangoHorario('16:00', '19:00'), '4:00 PM a 7:00 PM');
  assert.equal(F.cruzaMedianoche('22:00', '01:00'), true);
  assert.equal(F.rangoHorario('22:00', '01:00'), '10:00 PM a 1:00 AM (día siguiente)');
});

test('validación de fecha y hora', () => {
  assert.equal(F.esFecha('2027-02-29'), false);
  assert.equal(F.esFecha('2028-02-29'), true);
  assert.equal(F.esHora('24:00'), false);
  assert.equal(F.esHora('9:00'), false);
  assert.equal(F.esHora('09:00'), true);
});

test('hoyEn respeta la zona horaria', () => {
  const t = new Date('2027-01-16T02:00:00Z');
  assert.equal(F.hoyEn('America/New_York', t), '2027-01-15');
  assert.equal(F.hoyEn('UTC', t), '2027-01-16');
});

'use strict';
// Fechas 'YYYY-MM-DD' y horas 'HH:MM' (24 h). La zona horaria solo define qué es "hoy".

const RE_FECHA = /^(\d{4})-(\d{2})-(\d{2})$/;
const RE_HORA = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

function hoyEn(tz, ahora = new Date()) {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(ahora);
  const p = {};
  for (const x of partes) p[x.type] = x.value;
  return `${p.year}-${p.month}-${p.day}`;
}

function esFecha(s) {
  if (typeof s !== 'string') return false;
  const m = RE_FECHA.exec(s);
  if (!m) return false;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function esHora(s) {
  return typeof s === 'string' && RE_HORA.test(s);
}

// '2027-01-15' -> 'Viernes 15 de enero'
function fechaLarga(s) {
  if (!esFecha(s)) return String(s);
  const m = RE_FECHA.exec(s);
  const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const dia = DIAS[dt.getUTCDay()];
  return `${dia.charAt(0).toUpperCase()}${dia.slice(1)} ${dt.getUTCDate()} de ${MESES[dt.getUTCMonth()]}`;
}

// '16:00' -> '4:00 PM', '00:30' -> '12:30 AM'
function hora12(s) {
  const m = RE_HORA.exec(s);
  if (!m) return String(s);
  const h = +m[1];
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}

// El turno termina al día siguiente cuando fin < inicio (p. ej. 22:00 -> 01:00).
function cruzaMedianoche(inicio, fin) {
  return esHora(inicio) && esHora(fin) && fin < inicio;
}

function rangoHorario(inicio, fin) {
  return `${hora12(inicio)} a ${hora12(fin)}${cruzaMedianoche(inicio, fin) ? ' (día siguiente)' : ''}`;
}

// Rango sin el sufijo "(día siguiente)": '20:00','01:00' -> '8:00 PM a 1:00 AM'
function rangoHorarioSimple(inicio, fin) {
  return `${hora12(inicio)} a ${hora12(fin)}`;
}

// Hora de llegada: inicio menos N minutos (cruza la medianoche hacia atrás). '00:15', 30 -> '11:45 PM'
function horaLlegada(inicio, minutosAntes) {
  const m = RE_HORA.exec(inicio);
  if (!m) return String(inicio);
  const total = (((+m[1] * 60 + +m[2] - minutosAntes) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(total / 60)).padStart(2, '0');
  const mm = String(total % 60).padStart(2, '0');
  return hora12(`${hh}:${mm}`);
}

// Desfase (ms) de la zona respecto a UTC en el instante dado.
function desfaseZona(tz, instante) {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(instante));
  const p = {};
  for (const x of partes) p[x.type] = +x.value;
  const comoUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return comoUtc - Math.floor(instante / 1000) * 1000;
}

// Fecha 'YYYY-MM-DD' + hora 'HH:MM' locales en la zona IANA -> milisegundos epoch UTC (o null si no son válidas).
function epochLocal(fecha, hora, tz) {
  if (!esFecha(fecha) || !esHora(hora)) return null;
  const f = RE_FECHA.exec(fecha);
  const h = RE_HORA.exec(hora);
  const nominal = Date.UTC(+f[1], +f[2] - 1, +f[3], +h[1], +h[2]);
  let t = nominal - desfaseZona(tz, nominal);
  const t2 = nominal - desfaseZona(tz, t); // corrige si el desfase cambió (horario de verano)
  if (t2 !== t) t = t2;
  return t;
}

module.exports = { hoyEn, esFecha, esHora, fechaLarga, hora12, cruzaMedianoche, rangoHorario, rangoHorarioSimple, horaLlegada, epochLocal };

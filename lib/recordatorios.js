'use strict';
const F = require('./fechas');

const MAX_INTENTOS = 6;
const RETRASO_INICIAL_MS = 20 * 1000;

function primerNombre(nombre) {
  return String(nombre || '').trim().split(/\s+/)[0] || '';
}

// Payload POSITIONAL de la plantilla: {{1}} nombre, {{2}} fecha, {{3}} horario, {{4}} hora de llegada.
function construirPayload(cfg, { nombre, fecha, inicio, fin, digits }) {
  const params = [
    primerNombre(nombre),
    F.fechaLarga(fecha),
    F.rangoHorarioSimple(inicio, fin),
    F.horaLlegada(inicio, cfg.llegadaMinutos),
  ];
  return {
    messaging_product: 'whatsapp',
    to: `+1${digits}`,
    type: 'template',
    template: {
      name: cfg.whatsappTemplate,
      language: { code: cfg.whatsappLang },
      components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }],
    },
  };
}

// Implementación real: usa fetch global contra Kapso. Devuelve {id} o lanza Error con mensaje breve (sin secretos).
function crearEnviadorKapso(cfg) {
  const url = `${cfg.kapsoBaseUrl.replace(/\/+$/, '')}/meta/whatsapp/v24.0/${encodeURIComponent(cfg.kapsoPhoneNumberId)}/messages`;
  return async (payload) => {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'X-API-Key': cfg.kapsoApiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20000),
      });
    } catch (e) {
      throw new Error('No se pudo conectar con Kapso.');
    }
    let data = null;
    try { data = await res.json(); } catch (e) { /* sin cuerpo */ }
    if (!res.ok) {
      let detalle = data && data.error && (typeof data.error === 'string' ? data.error : (data.error.message || data.error.error_user_msg || ''));
      detalle = detalle ? String(detalle).replace(/\s+/g, ' ').slice(0, 160) : '';
      throw new Error(`Kapso respondió ${res.status}${detalle ? ': ' + detalle : ''}`);
    }
    const id = data && Array.isArray(data.messages) && data.messages[0] && data.messages[0].id;
    if (!id) throw new Error('Kapso no devolvió el id del mensaje.');
    return { id };
  };
}

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));
const textoError = (e) => String((e && e.message) || 'Error desconocido').slice(0, 200);

function crearRecordatorios({ db, cfg, enviar, ahora = () => Date.now(), log = () => {} }) {
  const q = {
    candidatos: db.prepare(`SELECT r.id, r.nombre, r.telefono_digits, t.fecha, t.inicio, t.fin
      FROM registros r JOIN turnos t ON t.id = r.turno_id
      WHERE r.whatsapp_optin = 1 AND (r.recordatorio_estado IS NULL OR (r.recordatorio_estado = 'error' AND r.recordatorio_intentos < ${MAX_INTENTOS}))
      ORDER BY t.fecha, t.inicio, r.id`),
    reclamar: db.prepare("UPDATE registros SET recordatorio_estado = 'enviando' WHERE id = ? AND (recordatorio_estado IS NULL OR recordatorio_estado = 'error')"),
    ok: db.prepare("UPDATE registros SET recordatorio_estado = 'enviado', recordatorio_enviado_en = ?, recordatorio_msg_id = ?, recordatorio_error = NULL WHERE id = ?"),
    fallo: db.prepare("UPDATE registros SET recordatorio_estado = 'error', recordatorio_intentos = recordatorio_intentos + 1, recordatorio_error = ? WHERE id = ?"),
    porId: db.prepare(`SELECT r.id, r.nombre, r.telefono_digits, r.whatsapp_optin, t.fecha, t.inicio, t.fin
      FROM registros r JOIN turnos t ON t.id = r.turno_id WHERE r.id = ?`),
  };
  const pausaMs = cfg.pausaEnvioMs === undefined ? 300 : cfg.pausaEnvioMs;
  let corriendo = false;
  let timerInicio = null;
  let timerPeriodico = null;

  // Envía y registra el resultado. Devuelve {id}; si falla, guarda el error y relanza.
  async function enviarFila(fila) {
    const payload = construirPayload(cfg, { nombre: fila.nombre, fecha: fila.fecha, inicio: fila.inicio, fin: fila.fin, digits: fila.telefono_digits });
    try {
      const r = await enviar(payload);
      q.ok.run(ahora(), r && r.id ? String(r.id) : null, fila.id);
      return r;
    } catch (e) {
      q.fallo.run(textoError(e), fila.id);
      throw e;
    }
  }

  async function revisar() {
    if (corriendo) return;
    corriendo = true;
    try {
      const t = ahora();
      const pendientes = q.candidatos.all().filter((f) => {
        const inicio = F.epochLocal(f.fecha, f.inicio, cfg.tz);
        return inicio !== null && inicio - cfg.recordatorioHoras * 3600e3 <= t && t < inicio;
      });
      let primero = true;
      for (const f of pendientes) {
        if (q.reclamar.run(f.id).changes !== 1) continue;
        if (!primero && pausaMs > 0) await dormir(pausaMs);
        primero = false;
        try {
          await enviarFila(f);
          log(`Recordatorio de WhatsApp enviado (inscripción ${f.id}).`);
        } catch (e) {
          log(`No se pudo enviar el recordatorio de WhatsApp (inscripción ${f.id}): ${textoError(e)}`);
        }
      }
    } catch (e) {
      log(`Error al revisar recordatorios de WhatsApp: ${textoError(e)}`);
    } finally {
      corriendo = false;
    }
  }

  // Envío manual (administrador): ignora la ventana y el estado previo. Lanza Error con status si no procede.
  async function enviarRegistro(id) {
    const f = q.porId.get(id);
    if (!f) { const e = new Error('Registro no encontrado.'); e.status = 404; throw e; }
    if (!f.whatsapp_optin) { const e = new Error('Esta persona no aceptó recibir recordatorios por WhatsApp.'); e.status = 409; throw e; }
    return enviarFila(f);
  }

  function iniciar() {
    if (!enviar) { log('Recordatorios de WhatsApp desactivados (falta KAPSO_API_KEY)'); return; }
    if (timerInicio || timerPeriodico) return;
    const cada = Math.max(1, cfg.recordatorioIntervaloMin) * 60 * 1000;
    timerInicio = setTimeout(() => {
      timerInicio = null;
      revisar();
      timerPeriodico = setInterval(revisar, cada);
      timerPeriodico.unref();
    }, RETRASO_INICIAL_MS);
    timerInicio.unref();
    log(`Recordatorios de WhatsApp activos (cada ${cfg.recordatorioIntervaloMin} min, ${cfg.recordatorioHoras} h antes del turno).`);
  }

  function detener() {
    if (timerInicio) clearTimeout(timerInicio);
    if (timerPeriodico) clearInterval(timerPeriodico);
    timerInicio = timerPeriodico = null;
  }

  return { revisar, iniciar, detener, enviarRegistro };
}

module.exports = { crearRecordatorios, crearEnviadorKapso, construirPayload, primerNombre, MAX_INTENTOS };

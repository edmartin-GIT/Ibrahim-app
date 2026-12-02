# Registro de servidores

Aplicación web para que voluntarios ("servidores") se inscriban en los turnos de un evento. Cada turno tiene un cupo; los turnos completos se bloquean. El administrador puede ver, buscar, editar y exportar las inscripciones, y gestionar turnos y textos del evento.

Tecnología: Node.js 22, Express 5, SQLite (better-sqlite3), Helmet, Docker Compose y Traefik. Frontend en HTML/CSS/JS plano (sin paso de compilación).

## Ejecutar en local

```bash
npm install
npm start          # abre http://localhost:3000
npm test           # pruebas con node --test
```

`npm start` no lee `.env` por sí solo; en local exporta las variables si las necesitas:

```bash
ADMIN_PASSWORD=una-clave-temporal SESSION_SECRET=algo-largo npm start
```

Variables: `PORT` (3000), `DATA_DIR` (`./data`; la base es `ibrahim.db`), `ADMIN_PASSWORD`, `SESSION_SECRET`, `TZ_EVENTO` (`America/New_York`), `TRUST_PROXY` (1), `EVENTO_CONFIG` (`./config/evento.json`).

## Configurar el evento (`config/evento.json`)

Este archivo **solo siembra la base de datos la primera vez** (cuando la tabla de turnos está vacía y nunca se había sembrado). Después, los turnos y textos se editan desde el panel de administración; cambiar el JSON no afecta una base ya creada. Para volver a sembrar desde cero, borra el volumen/carpeta de datos.

```json
{
  "organizacion": "",
  "titulo": "Registro de servidores",
  "subtitulo": ["Línea 1.", "Línea 2."],
  "fechas_texto": "Fechas por confirmar",
  "turnos": [
    {"fecha":"2026-12-11","nombre":"Turno 1","inicio":"15:00","fin":"20:00","cupo":10}
  ]
}
```

- `fecha` en formato `AAAA-MM-DD`; `inicio` y `fin` en 24 horas (`HH:MM`). Se muestran como "Viernes 11 de diciembre" y "3:00 PM a 8:00 PM".
- Si `fin` es menor que `inicio` (por ejemplo `22:00` a `01:00`) el turno cruza la medianoche y se muestra con "(día siguiente)".
- Puedes usar otro archivo con `EVENTO_CONFIG=/ruta/otro.json`.

## Primer ingreso del administrador

1. En la página pública, pulsa **Administrador** (pie de la tarjeta).
2. La clave temporal es `ADMIN_PASSWORD` si la definiste; si no, la app genera una aleatoria al arrancar y la imprime en el log (`docker compose logs ibrahim` o la consola de `npm start`).
3. Al entrar con la temporal, la app obliga a crear una clave nueva (mínimo 10 caracteres). Se guarda con scrypt en la base de datos y la temporal deja de funcionar.
4. Si olvidas la clave: `npm run reset-admin` (en Docker: `docker compose exec ibrahim node scripts/reset-admin.js` y luego `docker compose restart ibrahim`). Volverá a pedirse una clave temporal.

Panel: **Inscritos** (agrupados por día y turno con conteo X/cupo, búsqueda, editar, eliminar, agregar persona, descargar CSV), **Turnos** (agregar, editar, eliminar; no se elimina un turno con inscritos ni se baja el cupo por debajo de los inscritos) y **Evento** (editar textos). El administrador solo puede exceder un cupo marcando "Permitir exceder el cupo".

## Despliegue en el VPS (Docker Compose + Traefik)

1. **DNS**: crea un registro `A` del dominio hacia la IP del VPS.
2. **Código**: `git clone <url-del-repo> /opt/ibrahim-app && cd /opt/ibrahim-app`.
3. **Configuración**: `cp .env.example .env` y edítalo: `DOMAIN`, `TRAEFIK_NETWORK` (por ejemplo `root_default`), `TRAEFIK_ENTRYPOINT` (`websecure`), `CERT_RESOLVER` (`mytlschallenge`), `SESSION_SECRET` (`openssl rand -hex 32`) y, opcionalmente, `ADMIN_PASSWORD` (solo como clave temporal). Revisa `config/evento.json` antes del primer arranque.
4. **Arrancar**: `docker compose up -d --build`. Si falta alguno de los datos de Traefik, Compose se detiene con un mensaje claro.
5. **Verificar**: `docker compose ps` (estado `healthy`), `docker compose logs ibrahim` (clave temporal si no definiste `ADMIN_PASSWORD`) y abre `https://<DOMAIN>`.

Los datos viven en el volumen `ibrahim-data`. Para un respaldo, copia `ibrahim.db` (modo WAL: usa `sqlite3 ... ".backup"` o detén el contenedor antes de copiar).

## Recordatorios por WhatsApp (Kapso)

Cada voluntario que marca la casilla "Acepto recibir un recordatorio de mi turno por WhatsApp" (marcada por defecto en el formulario público) recibe un mensaje con una plantilla aprobada de Meta, enviado a través de Kapso, `RECORDATORIO_HORAS` horas (24 por defecto) antes de que empiece su turno, una sola vez por inscripción.

- **Variables** (ver `.env.example`): `KAPSO_API_KEY` (vacía = recordatorios desactivados), `KAPSO_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE`, `WHATSAPP_TEMPLATE_LANG`, `RECORDATORIO_HORAS`, `LLEGADA_MINUTOS_ANTES`, `RECORDATORIO_INTERVALO_MIN` y `KAPSO_API_BASE_URL` (solo https). La clave nunca se guarda en el código ni se muestra en el panel.
- **Cómo funciona**: cada `RECORDATORIO_INTERVALO_MIN` minutos (y 20 s después de arrancar) el servidor busca inscripciones con opt-in cuyo turno empiece dentro de las próximas 24 h y aún no haya empezado; quien se inscribe con menos de 24 h de anticipación recibe el mensaje en la siguiente revisión. La hora de inicio se interpreta en `TZ_EVENTO`. Los envíos fallidos se reintentan en las siguientes revisiones (máximo 6 intentos). Si el servidor se cae durante un envío, esa inscripción queda en "Enviando" y no se reenvía sola: usa el botón manual.
- **Plantilla** (parámetros en orden): 1 nombre (solo el primero), 2 fecha ("Viernes 11 de diciembre"), 3 horario ("8:00 PM a 1:00 AM"), 4 hora de llegada (inicio menos `LLEGADA_MINUTOS_ANTES`).
- **Probar desde el panel**: en **Evento** > tarjeta **WhatsApp** se ve si está activo y los conteos, y puedes enviar un mensaje de prueba a tu propio número. En **Inscritos** cada persona muestra su estado (No, Pendiente, Enviando, Enviado, Error) y las que aceptaron tienen el botón **Enviar recordatorio** para enviarlo (o reenviarlo) al momento. Si cambias a alguien de turno, su recordatorio vuelve a quedar pendiente. El CSV incluye las columnas `WhatsApp` y `Recordatorio`.
- Las inscripciones ya existentes antes de activar esta función quedan sin opt-in (no reciben mensajes); el administrador puede activarlo al editar a la persona.
- Las respuestas de los voluntarios llegan a la bandeja de entrada de Kapso, no a esta aplicación.

## Seguridad

Cabeceras con Helmet (CSP estricta, sin scripts en línea), límite de intentos en registro y login, cookie de sesión HMAC `httpOnly` + `SameSite=Strict`, comprobación de cupo dentro de una única transacción SQLite, y exportación CSV protegida contra inyección de fórmulas.

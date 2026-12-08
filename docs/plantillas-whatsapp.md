# Plantillas de WhatsApp (Meta Cloud API)

Estas son las cuatro plantillas aprobadas por la regla 5. Todas se registran en el WhatsApp Manager con categoría **UTILITY** e idioma `es`. El texto es transaccional: informa sobre una atención agendada, un cuestionario clínico pendiente o créditos ya pagados. No incluye ofertas, descuentos ni invitaciones a comprar.

El orden de las variables coincide con `noticeContent()` en `src/modules/retention/domain/outbox.ts`. Si se cambia el texto en Meta, hay que mantener el mismo número y orden de variables.

Por privacidad, ninguna plantilla menciona el tipo de prestación (psicoterapia, psiquiatría, etc.) ni datos clínicos.

## 1. `recordatorio_48h`

Se envía 48 horas antes de una cita agendada.

| Variable | Contenido | Ejemplo |
|---|---|---|
| {{1}} | Nombre de pila | Ana |
| {{2}} | Fecha y hora (Chile) | martes 15 de diciembre, 18:30 |
| {{3}} | Enlace al portal | https://app.koinonos.cl/portal |

Cuerpo:

> Hola {{1}}, te recordamos tu atención en Koinonos el {{2}} (hora de Chile). Puedes confirmar, reprogramar o cancelar sin cargo hasta 24 horas antes en {{3}}.

## 2. `recordatorio_2h`

Se envía 2 horas antes de la cita.

| Variable | Contenido | Ejemplo |
|---|---|---|
| {{1}} | Nombre de pila | Ana |
| {{2}} | Hora (Chile) | 18:30 |
| {{3}} | Enlace al portal | https://app.koinonos.cl/portal |

Cuerpo:

> Hola {{1}}, tu atención en Koinonos es hoy a las {{2}} (hora de Chile). Si es en línea, ingresa a la sala desde {{3}} unos minutos antes.

## 3. `alerta_rom_24h`

Se envía 24 horas antes de una sesión que tiene un cuestionario de seguimiento (ROM: PHQ-9 / GAD-7) en las sesiones 1, 5 y 9. Se manda un solo aviso por cita, aunque haya más de un cuestionario.

| Variable | Contenido | Ejemplo |
|---|---|---|
| {{1}} | Nombre de pila | Ana |
| {{2}} | Enlace al portal | https://app.koinonos.cl/portal |

Cuerpo:

> Hola {{1}}, antes de tu sesión de mañana tienes un cuestionario breve de seguimiento. Respóndelo en {{2}}; toma menos de 5 minutos.

## 4. `inactividad_12d`

Se envía cuando el paciente lleva 12 días sin agendar y tiene créditos pagados. Solo habla de los créditos ya pagados y de su fecha de vencimiento. Si el plan no tiene créditos disponibles, el aviso no se envía.

| Variable | Contenido | Ejemplo |
|---|---|---|
| {{1}} | Nombre de pila | Ana |
| {{2}} | Créditos pagados disponibles | 3 |
| {{3}} | Fecha de vencimiento de los créditos | 31 de marzo de 2027 |
| {{4}} | Enlace al portal | https://app.koinonos.cl/portal |

Cuerpo:

> Hola {{1}}, tienes {{2}} sesiones pagadas disponibles en tu plan, vigentes hasta el {{3}}. Puedes agendarlas en {{4}}.

## Si Meta reclasifica una plantilla como MARKETING

1. Cambiar `category` a `"MARKETING"` para esa plantilla en `patientRetention.whatsappTemplates` (`src/config/koinonos.config.ts`).
2. Desde ese momento el canal principal de ese aviso es correo + aviso in-app. WhatsApp se usa solo para cuentas de alto riesgo, definidas en `patientRetention.highRiskAccount` (créditos que vencen en 30 días o menos, o 24 días o más sin actividad).

## Reintentos y respaldo (regla 6)

- Clave de idempotencia: `sha256(appointment_id + ":" + trigger_type)`. Una misma clave no se envía dos veces al mismo destinatario.
- Error 5xx o timeout sin `wamid`: hasta 2 reintentos, a los 5 y 15 minutos.
- Si Meta devolvió `wamid`, o el error es permanente (4xx), no se reintenta por WhatsApp. Se envía el correo de respaldo y se registra una incidencia en el panel de operaciones (`/admin/operaciones`).
- Una falla informada después por el webhook de estados (`status = failed`) sigue el mismo camino: correo de respaldo e incidencia.

## Aviso que no usa WhatsApp

`receta_vence_25d` (día 25 de una receta retenida o cheque) se envía solo por correo y aviso in-app, porque no es una de las cuatro plantillas aprobadas.

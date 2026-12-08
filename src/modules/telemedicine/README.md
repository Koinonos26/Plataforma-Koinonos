# Videoconsulta WebRTC

**Se implementa en:** Fase 3.

Adaptador desacoplado (LiveKit/Daily/Twilio), prueba pre-sala, fallback a solo audio y telemetría en `call_quality_telemetry`. Sin grabación por defecto.

## Capas

- `domain/`: reglas puras en TypeScript, sin dependencias de framework ni base de datos. Aquí van las pruebas unitarias más importantes.
- `application/`: casos de uso. Orquestan el dominio y abren transacciones con `withRlsContext`.
- `infrastructure/`: acceso a Prisma, adaptadores externos (pasarelas, SII, WhatsApp, video).
- `ui/`: componentes React del módulo.

Regla de dependencia: `ui → application → domain`; `infrastructure` implementa interfaces declaradas en `domain`. Un módulo no importa el `infrastructure/` de otro.

# Agenda, ring-fencing y SMA

**Se implementa en:** Fase 3.

Bloques autogestionados, política no-show, reserva de cupos de Psiquiatría IJ vía `clinical_core.reserve_ring_fence_slot()` y sala grupal MEV de 6 a 8 pacientes.

## Capas

- `domain/`: reglas puras en TypeScript, sin dependencias de framework ni base de datos. Aquí van las pruebas unitarias más importantes.
- `application/`: casos de uso. Orquestan el dominio y abren transacciones con `withRlsContext`.
- `infrastructure/`: acceso a Prisma, adaptadores externos (pasarelas, SII, WhatsApp, video).
- `ui/`: componentes React del módulo.

Regla de dependencia: `ui → application → domain`; `infrastructure` implementa interfaces declaradas en `domain`. Un módulo no importa el `infrastructure/` de otro.

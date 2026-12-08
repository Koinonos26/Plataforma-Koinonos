# Portal C: colegios MTSS

**Implementado en:** Fase 4.

Tamizaje Dual-Factor agregado, tablero CICO, gestor de los 4 protocolos con plazos 24 h/48 h/10 días, derivación Fast-Track Tramo 3 y carpeta mensual PME/SEP. Sin acceso a fichas (RLS).

## Capas

- `domain/`: reglas puras en TypeScript, sin dependencias de framework ni base de datos. Aquí van las pruebas unitarias más importantes.
- `application/`: casos de uso. Orquestan el dominio y abren transacciones con `withRlsContext`.
- `infrastructure/`: acceso a Prisma, adaptadores externos (pasarelas, SII, WhatsApp, video).
- `ui/`: componentes React del módulo.

Regla de dependencia: `ui → application → domain`; `infrastructure` implementa interfaces declaradas en `domain`. Un módulo no importa el `infrastructure/` de otro.

# Motor de triaje determinista de 12 ítems

**Se implementa en:** Fase 2.

Evalúa los bloques A → B → B2 → C → D → E en orden estricto. El primer bloqueo vital corta la ejecución y muestra *4141 y Salud Responde. Lee reglas desde `triage` en koinonos.config.ts y persiste en `clinical_core.triage_sessions` y `safety_incidents`.

## Capas

- `domain/`: reglas puras en TypeScript, sin dependencias de framework ni base de datos. Aquí van las pruebas unitarias más importantes.
- `application/`: casos de uso. Orquestan el dominio y abren transacciones con `withRlsContext`.
- `infrastructure/`: acceso a Prisma, adaptadores externos (pasarelas, SII, WhatsApp, video).
- `ui/`: componentes React del módulo.

Regla de dependencia: `ui → application → domain`; `infrastructure` implementa interfaces declaradas en `domain`. Un módulo no importa el `infrastructure/` de otro.

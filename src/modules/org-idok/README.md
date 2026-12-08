# Desarrollo organizacional IDOK-42

**Implementado en:** Fase 4.

Encuesta anónima por QR (`/e/<token>`, rol `koinonos_survey`), inversión de ítems (R), fusión de unidades y reporte por bloque con k-anonimato n ≥ 5. Nunca lee respuestas individuales. Cada campaña congela la versión de textos (`v0.9-draft`) y los cortes provisorios de la configuración (`thresholds_json`, `calibration_status`). Ver `docs/ARQUITECTURA.md`, secciones 9.2 y 10.

## Capas

- `domain/`: reglas puras en TypeScript, sin dependencias de framework ni base de datos. Aquí van las pruebas unitarias más importantes.
- `application/`: casos de uso. Orquestan el dominio y abren transacciones con `withRlsContext`.
- `infrastructure/`: acceso a Prisma, adaptadores externos (pasarelas, SII, WhatsApp, video).
- `ui/`: componentes React del módulo.

Regla de dependencia: `ui → application → domain`; `infrastructure` implementa interfaces declaradas en `domain`. Un módulo no importa el `infrastructure/` de otro.

# Panel ejecutivo y tesorería

**Fase:** 5 (completa).

MRR, churn PAT, ocupación por especialidad, alerta 85 % Psiquiatría IJ, NPS y flujo de caja con proyección F29.

## Capas

- `domain/`: reglas puras en TypeScript, sin dependencias de framework ni base de datos. Aquí van las pruebas unitarias más importantes.
- `application/`: casos de uso. Orquestan el dominio y abren transacciones con `withRlsContext`.
- `infrastructure/`: acceso a Prisma, adaptadores externos (pasarelas, SII, WhatsApp, video).
- `ui/`: componentes React del módulo.

Regla de dependencia: `ui → application → domain`; `infrastructure` implementa interfaces declaradas en `domain`. Un módulo no importa el `infrastructure/` de otro.

## Estado (8 de diciembre de 2026)

Implementado. `domain/cashflow.ts` proyecta la caja a 6 meses (regla pura, con pruebas) y `application/panel.ts` lee `platform.executive_kpis`. Pantalla: `/admin/panel` (Finanzas y Administración).

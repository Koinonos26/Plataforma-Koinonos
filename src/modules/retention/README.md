# Retención de pacientes y especialistas

**Se implementa en:** Fases 2 y 3; ciclo de liquidación mensual el 7 de diciembre de 2026.

Recordatorios 48 h/2 h, alerta de 12 días sin agendar, transición del día 21, billetera del especialista (65/68/70 %, BHE vs. Sociedad de Profesionales, bono 6 % EBITDA) y liquidación mensual con carga de BHE o factura exenta, Lotes 1 y 2 y nómina CSV (`docs/ARQUITECTURA.md`, sección 10).

## Capas

- `domain/`: reglas puras en TypeScript, sin dependencias de framework ni base de datos. Aquí van las pruebas unitarias más importantes.
- `application/`: casos de uso. Orquestan el dominio y abren transacciones con `withRlsContext`.
- `infrastructure/`: acceso a Prisma, adaptadores externos (pasarelas, SII, WhatsApp, video).
- `ui/`: componentes React del módulo.

Regla de dependencia: `ui → application → domain`; `infrastructure` implementa interfaces declaradas en `domain`. Un módulo no importa el `infrastructure/` de otro.

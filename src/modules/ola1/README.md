# Programas Ola 1

**Implementado en:** Fase 4.

CRAFT (#5), Retorno al Trabajo OMS (#4), Crisis y Duelo 25/60 UF (#6) y contratos UnACh/CALA (#3). Cada uno detrás de su feature flag, apagada por defecto. Reglas en `docs/ARQUITECTURA.md`, sección 9.4; precios y tarifas cerrados en la sección 10 (CRAFT $160.000 / $120.000 en 2 cuotas; crisis 12/15/60 UF). Procesos programados `crisis-sla` y `craft-settle`.

## Capas

- `domain/`: reglas puras en TypeScript, sin dependencias de framework ni base de datos. Aquí van las pruebas unitarias más importantes.
- `application/`: casos de uso. Orquestan el dominio y abren transacciones con `withRlsContext`.
- `infrastructure/`: acceso a Prisma, adaptadores externos (pasarelas, SII, WhatsApp, video).
- `ui/`: componentes React del módulo.

Regla de dependencia: `ui → application → domain`; `infrastructure` implementa interfaces declaradas en `domain`. Un módulo no importa el `infrastructure/` de otro.

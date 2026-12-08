# Cuidado pastoral y bolsas PAE

**Implementado en:** Fase 4.

Bolsas con número público desde 101, códigos `PA-` independientes (se muestran una vez y se guarda solo su hash), canje en `/portal/canjear`, consumo de créditos sin identidad y factura ciega "Bolsa Institucional Anónima N° X" emitida por FINANCE. Ver `docs/ARQUITECTURA.md`, sección 9.3.

## Capas

- `domain/`: reglas puras en TypeScript, sin dependencias de framework ni base de datos. Aquí van las pruebas unitarias más importantes.
- `application/`: casos de uso. Orquestan el dominio y abren transacciones con `withRlsContext`.
- `infrastructure/`: acceso a Prisma, adaptadores externos (pasarelas, SII, WhatsApp, video).
- `ui/`: componentes React del módulo.

Regla de dependencia: `ui → application → domain`; `infrastructure` implementa interfaces declaradas en `domain`. Un módulo no importa el `infrastructure/` de otro.

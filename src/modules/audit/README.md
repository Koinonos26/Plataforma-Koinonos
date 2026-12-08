# Centro de Auditoría

**Fase:** 5 (completa).

Lectura de `audit_core.audit_logs`, verificación de la cadena con `audit_core.verify_chain()` y exportación de los 4 paquetes oficiales.

## Capas

- `domain/`: reglas puras en TypeScript, sin dependencias de framework ni base de datos. Aquí van las pruebas unitarias más importantes.
- `application/`: casos de uso. Orquestan el dominio y abren transacciones con `withRlsContext`.
- `infrastructure/`: acceso a Prisma, adaptadores externos (pasarelas, SII, WhatsApp, video).
- `ui/`: componentes React del módulo.

Regla de dependencia: `ui → application → domain`; `infrastructure` implementa interfaces declaradas en `domain`. Un módulo no importa el `infrastructure/` de otro.

## Estado (8 de diciembre de 2026)

Implementado. `domain/packages.ts` define los 4 paquetes y el manifiesto; `application/packages.ts` verifica la cadena y arma el ZIP (CSV por conjunto + `manifest.json` con SHA-256) y registra la descarga en la bitácora. Pantalla: `/admin/auditoria`; descarga: `/api/admin/auditoria/paquete?tipo=…&desde=…&hasta=…`.

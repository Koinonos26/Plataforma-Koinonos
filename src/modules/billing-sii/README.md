# Facturación electrónica SII multi-emisor

**Fase:** 5 (completa).

SpA (41, 33, 61) y Fundación (34, 61), folios CAF con alerta bajo 15 %, cola de contingencia, IVA proporcional (Art. 23 N° 3 DL 825) y borrador F29.

## Capas

- `domain/`: reglas puras en TypeScript, sin dependencias de framework ni base de datos. Aquí van las pruebas unitarias más importantes.
- `application/`: casos de uso. Orquestan el dominio y abren transacciones con `withRlsContext`.
- `infrastructure/`: acceso a Prisma, adaptadores externos (pasarelas, SII, WhatsApp, video).
- `ui/`: componentes React del módulo.

Regla de dependencia: `ui → application → domain`; `infrastructure` implementa interfaces declaradas en `domain`. Un módulo no importa el `infrastructure/` de otro.

## Estado (8 de diciembre de 2026)

Implementado. `domain/dte.ts` lee el CAF, firma el TED y arma el XML (boleta con formato de boleta; factura y nota de crédito con Acteco y referencia). `infrastructure/provider.ts` envía al proveedor DTE (`DTE_API_URL`); la firma XMLDSig con el certificado de la empresa la pone el proveedor. `application/dte-service.ts` registra CAF, encola facturas B2B, despacha con contingencia, alerta folios y calcula el F29. Pantalla: `/admin/tributario`.

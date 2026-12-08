# Ficha clínica única (DS 41)

**Se implementa en:** Fase 3.

Evoluciones SOAP con firma e inmutabilidad (garantizada en la BD), adendas, CIE-10/DSM-5-TR, recetas con RNPI, certificados, pruebas psicométricas y exportador HL7 FHIR R4.

## Capas

- `domain/`: reglas puras en TypeScript, sin dependencias de framework ni base de datos. Aquí van las pruebas unitarias más importantes.
- `application/`: casos de uso. Orquestan el dominio y abren transacciones con `withRlsContext`.
- `infrastructure/`: acceso a Prisma, adaptadores externos (pasarelas, SII, WhatsApp, video).
- `ui/`: componentes React del módulo.

Regla de dependencia: `ui → application → domain`; `infrastructure` implementa interfaces declaradas en `domain`. Un módulo no importa el `infrastructure/` de otro.

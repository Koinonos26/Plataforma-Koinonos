# Pagos

**Fase:** 5 (completa).

Adaptadores idempotentes Webpay Plus, Oneclick/PAT (reintentos d+1/d+3/d+7) y Khipu/transferencia. Webhooks con HMAC y `webhook_events` para no procesar dos veces.

## Capas

- `domain/`: reglas puras en TypeScript, sin dependencias de framework ni base de datos. Aquí van las pruebas unitarias más importantes.
- `application/`: casos de uso. Orquestan el dominio y abren transacciones con `withRlsContext`.
- `infrastructure/`: acceso a Prisma, adaptadores externos (pasarelas, SII, WhatsApp, video).
- `ui/`: componentes React del módulo.

Regla de dependencia: `ui → application → domain`; `infrastructure` implementa interfaces declaradas en `domain`. Un módulo no importa el `infrastructure/` de otro.

## Estado (8 de diciembre de 2026)

Implementado. Archivos principales:

- `domain/payments.ts`: pasarelas por plan, órdenes de compra, firma Khipu y lectura de respuestas (Webpay, Oneclick, Bci Pagos, Khipu).
- `infrastructure/gateways.ts`: clientes HTTP de Transbank (Webpay Plus 1.2, Oneclick Mall 1.2), Khipu v3 y Bci Pagos (Mastercard Gateway), más la versión simulada para pruebas (`PAYMENTS_FAKE=1`).
- `application/payment-service.ts`: checkout, inicio de pago, inscripción de tarjeta, cobro PAT, retornos y webhook, devoluciones.
- `infrastructure/return-page.ts`: página intermedia de retorno (sesión `SameSite=Strict`).

Rutas: `/api/portal/checkout`, `/api/portal/pagos/[id]`, `/api/portal/tarjeta`, `/api/pagos/webpay/retorno`, `/api/pagos/oneclick/inscripcion`, `/api/pagos/bci/retorno`, `/api/webhooks/khipu`, `/api/admin/pagos/[id]/devolucion`. Pantalla del paciente: `/portal/pagos`.

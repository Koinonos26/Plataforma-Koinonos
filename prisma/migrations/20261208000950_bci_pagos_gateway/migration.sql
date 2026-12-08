-- Bci Pagos (comercio electrónico sobre Mastercard Gateway, Hosted Checkout).
-- Va en su propia migración: un valor nuevo de enum no se puede usar en la
-- misma transacción que lo crea.
ALTER TYPE billing."PaymentGateway" ADD VALUE IF NOT EXISTS 'BCI_PAGOS';

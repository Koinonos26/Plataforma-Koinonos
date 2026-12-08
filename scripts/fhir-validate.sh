#!/usr/bin/env bash
# Compuerta obligatoria antes de producción y de la certificación CENS:
# valida los recursos FHIR que genera la plataforma con el HL7 FHIR Validator
# CLI contra la Guía Core-CL (hl7.fhir.cl.clcore) y las extensiones propias
# de Koinonos (fhir/definitions). Falla si hay al menos un error.
#
# Uso:
#   npm run fhir:validate                 # valida la ficha de ejemplo (tests/fixtures/fhir-sample.ts)
#   npm run fhir:validate -- export.json  # valida además Bundles exportados (sin datos reales fuera de producción)
#
# Variables:
#   FHIR_IG_VERSION       versión de hl7.fhir.cl.clcore (por defecto la de koinonos.config.ts: 1.9.4)
#   FHIR_VALIDATOR_JAR    ruta a validator_cli.jar (si no, se descarga la última versión oficial)
#   FHIR_TX               servidor de terminología (por defecto el del validador, tx.fhir.org; "n/a" para omitir)
#   FHIR_VALIDATOR_HEAP   memoria de Java (por defecto 6g)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$ROOT/.fhir-validator"
IG_VERSION="${FHIR_IG_VERSION:-1.9.4}"
JAR="${FHIR_VALIDATOR_JAR:-$WORK/validator_cli.jar}"
HEAP="${FHIR_VALIDATOR_HEAP:-6g}"
mkdir -p "$WORK"

if ! command -v java >/dev/null 2>&1; then
  echo "Falta Java 17 o superior (requisito del HL7 FHIR Validator)." >&2
  exit 2
fi

if [ ! -f "$JAR" ]; then
  echo "Descargando HL7 FHIR Validator CLI…"
  curl -fsSL -o "$JAR" https://github.com/hapifhir/org.hl7.fhir.core/releases/latest/download/validator_cli.jar
fi

SAMPLES="$WORK/samples"
rm -rf "$SAMPLES"
FHIR_SAMPLE_OUT="$SAMPLES" npx vitest run --project fhir --reporter=dot >/dev/null

TX_ARGS=()
if [ -n "${FHIR_TX:-}" ]; then TX_ARGS=(-tx "$FHIR_TX"); fi

REPORT="$WORK/report.txt"
set +e
java "-Xmx$HEAP" -jar "$JAR" "$SAMPLES"/*.json "$@" \
  -version 4.0.1 \
  -ig "hl7.fhir.cl.clcore#$IG_VERSION" \
  -ig "$ROOT/fhir/definitions" \
  "${TX_ARGS[@]}" >"$REPORT" 2>&1
STATUS=$?
set -e

grep -E "^-- |^(Success|\*FAILURE\*)|^\s+Error @" "$REPORT" || true
if [ $STATUS -ne 0 ] || grep -q '^\*FAILURE\*' "$REPORT" || grep -q 'Unable to load validationEngine' "$REPORT"; then
  echo "Validación FHIR Core-CL: FALLÓ. Detalle completo en $REPORT" >&2
  exit 1
fi
echo "Validación FHIR Core-CL ($IG_VERSION): sin errores. Detalle en $REPORT"

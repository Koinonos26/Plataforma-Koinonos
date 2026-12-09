# Instituciones: puerta de entrada y origen

**Implementado en:** integración educación y laboral, paso 2.

Enlace de convenio `/c/<access_slug>` por institución (colegio, empresa, universidad, campo), que lleva al tamizaje con el origen marcado. La ficha muestra al equipo tratante por dónde llegó el paciente (convenio, Fast-Track, bolsa o Retorno al Trabajo). La institución no ve quién usó su enlace. Ver `docs/ARQUITECTURA.md`, sección 12.

## Capas

- `domain/`: reglas puras (canal según tipo de institución, textos del origen).
- `application/`: consultas a las funciones de la base con `withRlsContext`.

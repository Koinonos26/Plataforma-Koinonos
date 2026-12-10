# KOINONOS · Propósito Compartido — reglas permanentes del repositorio

Plataforma de salud mental, Medicina del Estilo de Vida, convivencia escolar (MTSS) y desarrollo
organizacional. Next.js 16 (App Router, `src/proxy.ts`), React 19, Prisma 7, Tailwind CSS 4.

## Antes de cambiar código

- No tocar backend, autenticación, base de datos ni rutas existentes salvo que se pida en forma expresa.
  Los cambios visuales van en `src/app/**/page.tsx`, `src/shared/ui/*`, `src/modules/*/ui/*` y `src/app/globals.css`.
- No agregar dependencias npm sin aprobación. Las tipografías se cargan con `next/font/google` (no requiere paquetes).
- Antes de abrir un PR: `npm run typecheck`, `npm run lint`, `npm test` y `npm run build` deben pasar.

## Sistema de diseño oficial

### Colores

| Token (Tailwind)             | Valor     | Uso                                                        |
|------------------------------|-----------|------------------------------------------------------------|
| `koinonos-primary`           | `#0C3352` | Azul Profundo: texto principal, encabezados, barras.        |
| `koinonos-secondary`         | `#1C8288` | Turquesa Clínico: botones y acciones principales.           |
| hover de secundario          | `#156A70` | Estado hover de botones turquesa.                           |
| `koinonos-accent`            | `#DE863A` | Dorado Propósito: destacados, CTA, bordes de acento.        |
| `koinonos-tint-accent`       | `#FDF3E7` | Tinte dorado para badges suaves.                            |
| `koinonos-bg`                | `#F4F7FA` | Fondo general.                                              |
| `koinonos-surface`           | `#FFFFFF` | Tarjetas.                                                   |
| `koinonos-border`            | `#D0DCE5` | Bordes.                                                     |
| `koinonos-tint-secondary`    | `#E8F4F5` | Tinte clínico.                                              |

- El dorado `#DE863A` nunca se usa como color de texto sobre blanco (contraste 2,77:1). Sobre dorado, el texto va en `#0C3352`.
- Los valores viven en `src/app/globals.css` (`@theme`) y en `brand.colors` de `src/config/koinonos.config.ts`: cambiar ambos juntos.

### Tipografía

- Títulos: **Plus Jakarta Sans** (`font-display`).
- Cuerpo, formularios y tablas: **Inter** (`font-sans`). Las cifras en tablas usan `tabular-nums`.
- Se cargan en `src/app/layout.tsx` con `next/font/google` y se exponen como `--font-jakarta` e `--font-inter`.

### Componentes

- Tarjetas: clase `k-card` o `<Card>` (`src/shared/ui/card.tsx`). En grillas, `flex flex-col justify-between h-full` para que queden simétricas.
- Botones: `<Button>` (`src/shared/ui/button.tsx`), objetivo táctil mínimo de 44 px.
- Grillas de catálogo: `grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5`.

## Reglas de redacción (copy)

- Español de Chile, norma culta, sin chilenismos coloquiales.
- Montos en pesos: `$161.500` (punto de miles, sin decimales). UF con coma decimal: `25,0 UF`.
  Usar `Intl.NumberFormat("es-CL")`.
- Nunca aplicar `.toLowerCase()` ni `.toUpperCase()` sobre nombres propios, siglas o rótulos que los contengan:
  `Isapre`, `Fonasa`, `MEV`, `IDOK-42`, `SII`, `NNA`, `ROM`, `MTSS`, `PAE`, nombres de personas e instituciones.
- Títulos y botones con mayúscula solo en la primera palabra y en nombres propios (`Abrir perfil`, `Entrar como Antonia Fuentes`).
- Sin numeración decorativa (`1.`, `2.`) en títulos de tarjetas.
- Textos de interfaz orientados al usuario final: describir lo que se puede ver o hacer, no detalles internos de implementación.

## Modo presentación (solo `APP_ENV=staging`)

- Catálogo en `src/app/presentacion/page.tsx`; metadatos visuales de cada perfil en
  `src/modules/identity/ui/presentation-catalog.ts` (sección, recorridos, badge, funciones).
- Las cuentas demo y la lógica de cambio de perfil están en `src/modules/identity/application/presentation.ts`
  y `src/app/api/demo/ver-como/route.ts`; al agregar una cuenta demo, agregar también su ficha en el catálogo.
- La barra superior (`presentation-bar.tsx` + `profile-switcher.tsx`) permite cambiar de perfil sin volver al catálogo.

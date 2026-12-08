import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { brand } from "@/config/koinonos.config";
import { PresentationBar } from "@/modules/identity/ui/presentation-bar";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: `${brand.name} — ${brand.tagline}`, template: `%s · ${brand.name}` },
  description: "Salud mental, Medicina del Estilo de Vida, convivencia escolar y desarrollo organizacional.",
  applicationName: brand.name,
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  themeColor: brand.colors.primary,
  width: "device-width",
  initialScale: 1,
};

/**
 * El layout lee los encabezados para que todas las páginas se rendericen por
 * solicitud: así Next.js aplica a sus scripts el nonce CSP que fija src/proxy.ts.
 */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await headers();
  return (
    <html lang="es-CL">
      <body className="min-h-dvh"><PresentationBar />{children}</body>
    </html>
  );
}

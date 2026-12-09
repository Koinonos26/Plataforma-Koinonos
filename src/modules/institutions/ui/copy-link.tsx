"use client";

import { useState } from "react";

/** Muestra un enlace y lo copia al portapapeles. */
export function CopyLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="flex flex-wrap items-center gap-2">
      <code className="rounded bg-koinonos-tint-primary px-2 py-1 text-sm">{url}</code>
      <button
        type="button"
        className="k-btn k-btn-ghost"
        onClick={() => {
          void navigator.clipboard?.writeText(url).then(() => setCopied(true)).catch(() => undefined);
        }}
      >
        {copied ? "Copiado" : "Copiar"}
      </button>
    </span>
  );
}

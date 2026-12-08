import type { ReactNode } from "react";
import { cn } from "@/shared/lib/cn";

const tones = {
  info: "border-koinonos-secondary/40 bg-koinonos-tint-secondary",
  warning: "border-koinonos-accent/50 bg-koinonos-tint-accent",
  danger: "border-light-red/50 bg-[#fdecea]",
  success: "border-light-green/40 bg-[#e9f5ee]",
} as const;

export function Alert({ tone = "info", title, children, className, live }: {
  tone?: keyof typeof tones;
  title?: string;
  children?: ReactNode;
  className?: string;
  /** "assertive" para errores que el lector de pantalla debe anunciar de inmediato. */
  live?: "polite" | "assertive";
}) {
  return (
    <div role={live === "assertive" ? "alert" : "status"} className={cn("rounded-[0.625rem] border p-4", tones[tone], className)}>
      {title && <p className="font-semibold">{title}</p>}
      {children && <div className={cn(title && "mt-1")}>{children}</div>}
    </div>
  );
}

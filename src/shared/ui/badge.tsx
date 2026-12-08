import type { HTMLAttributes } from "react";
import { cn } from "@/shared/lib/cn";

export function Badge({ className, ...p }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn("inline-flex items-center rounded-full bg-koinonos-tint-secondary px-2.5 py-0.5 text-sm font-semibold text-koinonos-primary", className)} {...p} />;
}

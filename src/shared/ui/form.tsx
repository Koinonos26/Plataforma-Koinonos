import { forwardRef, type InputHTMLAttributes, type LabelHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";
import { cn } from "@/shared/lib/cn";

const field =
  "block w-full min-h-11 rounded-[0.625rem] border border-koinonos-border bg-white px-3 text-base text-koinonos-primary placeholder:text-koinonos-primary/50 aria-[invalid=true]:border-light-red";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className, ...p }, ref) => (
  <input ref={ref} className={cn(field, className)} {...p} />
));
Input.displayName = "Input";

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(({ className, ...p }, ref) => (
  <select ref={ref} className={cn(field, className)} {...p} />
));
Select.displayName = "Select";

export function Label({ className, ...p }: LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("mb-1 block font-semibold", className)} {...p} />;
}

/** Campo con etiqueta, ayuda y error ligados por aria-describedby. */
export function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      {hint && <p id={`${id}-hint`} className="mb-1 text-sm text-koinonos-primary/70">{hint}</p>}
      {children}
      {error && <p id={`${id}-error`} role="alert" className="mt-1 text-sm font-semibold text-light-red">{error}</p>}
    </div>
  );
}

export function describedBy(id: string, hint?: string, error?: string): string | undefined {
  return [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
}

/**
 * Grupo de opciones como tarjetas grandes (radio nativo: teclado y lector de
 * pantalla funcionan sin JavaScript adicional).
 */
export function ChoiceGroup<T extends string | number>({
  name, legend, options, value, onChange, hint,
}: {
  name: string;
  legend: string;
  hint?: string;
  options: readonly { value: T; label: string }[];
  value: T | undefined;
  onChange: (v: T) => void;
}) {
  return (
    <fieldset>
      <legend className="font-display text-lg font-bold">{legend}</legend>
      {hint && <p className="mt-1 text-sm text-koinonos-primary/70">{hint}</p>}
      <div className="mt-3 grid gap-2">
        {options.map((o) => {
          const id = `${name}-${o.value}`;
          const checked = value === o.value;
          return (
            <label
              key={String(o.value)}
              htmlFor={id}
              className={cn(
                "flex min-h-12 cursor-pointer items-center gap-3 rounded-[0.625rem] border px-4 py-3",
                checked ? "border-koinonos-secondary bg-koinonos-tint-secondary" : "border-koinonos-border bg-white hover:bg-koinonos-bg",
              )}
            >
              <input id={id} type="radio" name={name} className="size-5 accent-koinonos-secondary" checked={checked} onChange={() => onChange(o.value)} />
              <span>{o.label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function Check({ id, label, checked, onChange }: { id: string; label: ReactNode; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label htmlFor={id} className="flex min-h-11 cursor-pointer items-start gap-3 py-1">
      <input id={id} type="checkbox" className="mt-1 size-5 shrink-0 accent-koinonos-secondary" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

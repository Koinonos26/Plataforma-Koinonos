/** Barra de progreso accesible (role=progressbar con valores). */
export function Progress({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = Math.round((value / max) * 100);
  return (
    <div>
      <div className="mb-1 flex justify-between text-sm"><span>{label}</span><span>{value} de {max}</span></div>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} className="h-2 rounded-full bg-koinonos-border">
        <div className="h-2 rounded-full bg-koinonos-secondary transition-[width]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

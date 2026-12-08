import { cn } from "@/shared/lib/cn";

const colors = { GREEN: "bg-light-green", YELLOW: "bg-light-yellow", ORANGE: "bg-light-orange", RED: "bg-light-red" } as const;
const order = ["GREEN", "YELLOW", "ORANGE", "RED"] as const;
const names = { GREEN: "Verde", YELLOW: "Amarillo", ORANGE: "Naranjo", RED: "Rojo" } as const;

/** Semáforo de bienestar: el color nunca es la única señal (lleva texto). */
export function WellbeingLight({ light }: { light: keyof typeof colors }) {
  return (
    <div className="flex items-center gap-3" role="img" aria-label={`Semáforo de bienestar: ${names[light]}`}>
      <div className="flex gap-1.5 rounded-full bg-koinonos-primary px-2.5 py-2" aria-hidden>
        {order.map((l) => (
          <span key={l} className={cn("size-5 rounded-full", l === light ? colors[l] : "bg-white/20")} />
        ))}
      </div>
      <span className="font-display text-lg font-bold">{names[light]}</span>
    </div>
  );
}

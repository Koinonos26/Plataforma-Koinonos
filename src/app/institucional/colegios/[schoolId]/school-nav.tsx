import Link from "next/link";

const items = [
  ["", "Resumen"], ["/protocolos", "Protocolos"], ["/cico", "CICO"], ["/tamizaje", "Tamizaje"], ["/sep", "Carpeta SEP"],
] as const;

export function SchoolNav({ schoolId, name, current }: { schoolId: string; name: string; current: (typeof items)[number][0] }) {
  return (
    <div className="mb-6 space-y-3">
      <p className="text-sm"><Link href="/institucional" className="underline">Portal institucional</Link> / {name}</p>
      <nav aria-label="Secciones del colegio" className="overflow-x-auto">
        <ul className="flex gap-1 border-b border-koinonos-border">
          {items.map(([href, label]) => (
            <li key={href}>
              <Link href={`/institucional/colegios/${schoolId}${href}`} aria-current={current === href ? "page" : undefined}
                className="inline-flex min-h-11 items-center whitespace-nowrap px-3 font-semibold hover:text-koinonos-secondary aria-[current=page]:border-b-2 aria-[current=page]:border-koinonos-secondary">
                {label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

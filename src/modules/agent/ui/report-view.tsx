/**
 * Muestra el informe del agente. Interpreta solo lo que el informe usa
 * (## y ### títulos, viñetas "- " y párrafos) y nunca inyecta HTML.
 */
type Block = { kind: "h2" | "h3" | "p"; text: string } | { kind: "ul"; items: string[] };

export function parseReport(md: string): Block[] {
  const out: Block[] = [];
  for (const raw of md.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("### ")) out.push({ kind: "h3", text: line.slice(4) });
    else if (line.startsWith("## ")) out.push({ kind: "h2", text: line.slice(3) });
    else if (/^[-*] /.test(line)) {
      const last = out.at(-1);
      if (last?.kind === "ul") last.items.push(line.slice(2));
      else out.push({ kind: "ul", items: [line.slice(2)] });
    } else out.push({ kind: "p", text: line });
  }
  return out;
}

const clean = (t: string) => t.replace(/\*\*(.+?)\*\*/g, "$1");

export function ReportView({ md }: { md: string }) {
  return (
    <div className="space-y-3">
      {parseReport(md).map((b, i) => {
        if (b.kind === "h2") return <h2 key={i} className="font-display text-xl font-bold">{clean(b.text)}</h2>;
        if (b.kind === "h3") return <h3 key={i} className="pt-2 font-semibold">{clean(b.text)}</h3>;
        if (b.kind === "ul") return <ul key={i} className="list-disc space-y-1 pl-5">{b.items.map((it, j) => <li key={j}>{clean(it)}</li>)}</ul>;
        return <p key={i}>{clean(b.text)}</p>;
      })}
    </div>
  );
}

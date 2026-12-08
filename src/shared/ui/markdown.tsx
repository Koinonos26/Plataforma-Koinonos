/**
 * Render mínimo y seguro de Markdown para textos institucionales
 * (consentimientos): títulos #, ##, párrafos, listas "- " y **negrita**.
 * No interpreta HTML: todo se escapa a través de React.
 */
import { Fragment, type ReactNode } from "react";

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") ? <strong key={i}>{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>,
  );
}

export function SimpleMarkdown({ source, headingOffset = 1 }: { source: string; headingOffset?: number }) {
  const blocks = source.trim().split(/\n{2,}/);
  return (
    <div className="space-y-3 leading-relaxed">
      {blocks.map((b, i) => {
        if (b.startsWith("## ")) {
          const H = `h${Math.min(2 + headingOffset, 6)}` as "h3";
          return <H key={i} className="pt-2 font-display text-lg font-bold">{inline(b.slice(3))}</H>;
        }
        if (b.startsWith("# ")) {
          const H = `h${Math.min(1 + headingOffset, 6)}` as "h2";
          return <H key={i} className="font-display text-xl font-bold">{inline(b.slice(2))}</H>;
        }
        if (b.split("\n").every((l) => l.startsWith("- "))) {
          return <ul key={i} className="list-disc space-y-1 pl-5">{b.split("\n").map((l, j) => <li key={j}>{inline(l.slice(2))}</li>)}</ul>;
        }
        return <p key={i}>{inline(b.replace(/\n/g, " "))}</p>;
      })}
    </div>
  );
}

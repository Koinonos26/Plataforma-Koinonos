"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

export interface NavItem { href: string; label: string }

/** Pestañas de un portal; marca la sección actual (aria-current) para lectores de pantalla y a la vista. */
export function NavLinks({ items, label, root }: { items: NavItem[]; label: string; root: string }) {
  const path = usePathname() ?? "";
  const current = (href: string) => (href === root ? path === root : path === href || path.startsWith(`${href}/`));
  return (
    <nav aria-label={label} className="-mb-px overflow-x-auto [scrollbar-width:none]">
      <ul className="flex gap-1">
        {items.map((n) => (
          <li key={n.href}>
            <Link href={n.href as "/"} className="k-nav-link" aria-current={current(n.href) ? "page" : undefined}>{n.label}</Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

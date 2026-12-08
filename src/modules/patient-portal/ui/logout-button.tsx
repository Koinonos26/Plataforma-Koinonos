"use client";
import { useRouter } from "next/navigation";
import { api } from "@/shared/lib/api";
import { Button } from "@/shared/ui/button";

export function LogoutButton() {
  const router = useRouter();
  return (
    <Button variant="ghost" size="sm" onClick={async () => { await api("/api/auth/logout", { body: {} }).catch(() => undefined); router.replace("/ingresar"); }}>
      Salir
    </Button>
  );
}

/**
 * Bancos de destino para la nómina de pago. Código = código de institución
 * de la CMF (ex SBIF), que es el que piden las cargas masivas
 * (columna "Banco Destino" de la nómina BCI).
 */
export const CHILE_BANKS = [
  { code: 1, name: "Banco de Chile / Edwards" },
  { code: 9, name: "Banco Internacional" },
  { code: 12, name: "BancoEstado" },
  { code: 14, name: "Scotiabank" },
  { code: 16, name: "BCI / MACH" },
  { code: 28, name: "Banco BICE" },
  { code: 31, name: "HSBC Bank" },
  { code: 37, name: "Banco Santander" },
  { code: 39, name: "Banco Itaú" },
  { code: 49, name: "Banco Security" },
  { code: 51, name: "Banco Falabella" },
  { code: 53, name: "Banco Ripley" },
  { code: 55, name: "Banco Consorcio" },
  { code: 59, name: "Banco BTG Pactual" },
  { code: 672, name: "Coopeuch" },
] as const;

export type BankName = (typeof CHILE_BANKS)[number]["name"];

export function bankCode(name: string): number | null {
  const n = name.trim().toLowerCase();
  return CHILE_BANKS.find((b) => b.name.toLowerCase() === n)?.code ?? null;
}

export function isKnownBank(name: string): boolean {
  return bankCode(name) !== null;
}

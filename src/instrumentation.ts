/** Se ejecuta una vez al iniciar cada instancia del servidor. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { applyStagingEnv } = await import("@/lib/staging-env");
    applyStagingEnv();
  }
}

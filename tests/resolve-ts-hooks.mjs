// Test-only resolve hook: Node's type stripping requires explicit file
// extensions, but the app code uses extensionless relative imports (Next.js
// style). This hook retries an extensionless relative import as `<path>.ts`.
// Registered by tests/regression.test.ts via module.register() before it
// dynamically imports lib/jupiter.ts. Never imported by app code.
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL &&
      !specifier.endsWith(".ts") &&
      !specifier.endsWith(".tsx") &&
      !specifier.endsWith(".js") &&
      !specifier.endsWith(".mjs")
    ) {
      return nextResolve(new URL(specifier + ".ts", context.parentURL).href, context);
    }
    throw err;
  }
}

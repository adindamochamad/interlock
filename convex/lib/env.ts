/**
 * Reading a deployment environment variable, in one place.
 *
 * Convex's own modules pull in ambient Node typings, but a module that imports
 * nothing from Convex (pure transport, like `lib/sentry.ts`) does not — so
 * `process` is declared here once instead of in every such file.
 *
 * Every name read through this helper is also declared in `convex.config.ts`,
 * which is the judge-readable list of what this backend may use. Values live
 * only in the deployment (`npx convex env set NAME`), never in the repository.
 */
declare const process: { env: Record<string, string | undefined> };

export function env(name: string): string | undefined {
  return process.env[name];
}

// Lets Node run the app's TypeScript files directly (Node 22.18+ / 24): adds the file endings Vite would add, and replaces
// the database client, so a test can never reach the real project.
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({
  resolve(specifier, context, next) {
    if (/\/supabase$/.test(specifier)) return { url: 'stub:supabase', shortCircuit: true };
    if (/^\.\.?\//.test(specifier) && !/\.\w+$/.test(specifier)) {
      for (const ending of ['.ts', '.tsx']) {
        const url = new URL(specifier + ending, context.parentURL);
        if (existsSync(fileURLToPath(url))) return next(url.href, context);
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'stub:supabase') {
      return { format: 'module', shortCircuit: true, source: 'export const supabase = new Proxy({}, { get() { throw new Error("no database in tests"); } }); export const storedSession = () => null;' };
    }
    return next(url, context);
  },
});

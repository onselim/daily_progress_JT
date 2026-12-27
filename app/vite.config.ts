import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** Pages that must open without a connection; their files are stored on the device ahead of time. */
const OFFLINE_PAGES = ['ProjectPickerPage', 'LoginPage', 'FieldProjectPage', 'ChecklistPage'];

function serviceWorker(): Plugin {
  return {
    name: 'service-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const files = new Set<string>();
      const add = (fileName: string) => {
        const chunk = bundle[fileName];
        if (!chunk || chunk.type !== 'chunk' || files.has(fileName)) return;
        files.add(fileName);
        const meta = (chunk as { viteMetadata?: { importedCss: Set<string>; importedAssets: Set<string> } }).viteMetadata;
        meta?.importedCss.forEach((f) => files.add(f));
        chunk.imports.forEach(add);
      };
      const missing = new Set(OFFLINE_PAGES);
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        if (chunk.isEntry) add(chunk.fileName);
        if (/\/i18n\/translations\/\w+\.ts$/.test(chunk.facadeModuleId ?? '')) add(chunk.fileName);
        const name = OFFLINE_PAGES.find((p) => chunk.facadeModuleId?.endsWith(`/${p}.tsx`));
        if (name) {
          add(chunk.fileName);
          missing.delete(name);
        }
      }
      if (missing.size > 0) this.error(`Pages for offline use not found in the build: ${[...missing].join(', ')}`);
      const list = ['/index.html', ...[...files].sort().map((f) => `/${f}`)];
      const source = readFileSync(new URL('./sw.template.js', import.meta.url), 'utf8');
      const version = createHash('sha256').update(source).update(list.join('\n')).digest('hex').slice(0, 12);
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: source.replace('__VERSION__', version).replace('__FILES__', JSON.stringify(list, null, 2)),
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), serviceWorker()],
});

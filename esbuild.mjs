import * as esbuild from 'esbuild';
import * as fs from 'fs';

const watch = process.argv.includes('--watch');
const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

/** @type {import('esbuild').BuildOptions} */
const extensionConfig = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'dist/extension.js',
  external: ['vscode'],
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  sourcemap: true,
  logLevel: 'info',
};

/** @type {import('esbuild').BuildOptions} */
const bridgeConfig = {
  entryPoints: ['src/bridge/stdioBridge.ts'],
  bundle: true,
  outfile: 'dist/stdio-bridge.js',
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  sourcemap: true,
  define: {
    __VS_AGENT_VERSION__: JSON.stringify(pkg.version ?? '0.0.0'),
  },
  banner: {
    js: '#!/usr/bin/env node',
  },
  logLevel: 'info',
};

async function main() {
  if (watch) {
    const extCtx = await esbuild.context(extensionConfig);
    const bridgeCtx = await esbuild.context(bridgeConfig);
    await Promise.all([extCtx.watch(), bridgeCtx.watch()]);
    console.log('[vs-agent] Watching extension and stdio bridge...');
  } else {
    await Promise.all([
      esbuild.build(extensionConfig),
      esbuild.build(bridgeConfig),
    ]);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

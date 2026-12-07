import * as esbuild from 'esbuild';
import * as fs from 'fs';
import Module from 'module';
import * as path from 'path';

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
  mainFields: ['module', 'main'],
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
  mainFields: ['module', 'main'],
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

function verifySelfContainedBundle(bundleRelPath, allowedExternals = []) {
  const bundleAbsPath = path.resolve(bundleRelPath);
  const allowed = new Set(allowedExternals);
  const origLoad = Module._load;

  const vscodeStub = {
    TreeItem: class {},
  };

  Module._load = function (request, parent, isMain) {
    if (request === bundleAbsPath) {
      return origLoad.apply(this, arguments);
    }
    if (allowed.has(request)) {
      return request === 'vscode' ? vscodeStub : {};
    }
    if (!Module.isBuiltin(request)) {
      throw new Error(
        `Bundle "${bundleRelPath}" has an unbundled external require("${request}").`
      );
    }
    return origLoad.apply(this, arguments);
  };

  try {
    const req = Module.createRequire(import.meta.url);
    const loaded = req(bundleAbsPath);
    if (typeof loaded.activate !== 'function') {
      throw new Error(`Bundle "${bundleRelPath}" did not export an activate() function.`);
    }
  } finally {
    Module._load = origLoad;
  }
}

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
    verifySelfContainedBundle('dist/extension.js', ['vscode']);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

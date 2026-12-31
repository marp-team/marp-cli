// Preload ESM-only parse5 into the CommonJS cache before jsdom requires it
// TODO: Remove this patch and use `/** @jest-environment jsdom */` when updating Marp CLI to v5 (Support only Node.js 22 or later)
if (!process.features.require_module) {
  const jsdom = require.resolve('jsdom')
  const parse5 = require('jiti').createJiti(jsdom)('parse5')

  // On Windows, jiti and Node.js can use different path separators for cache keys.
  const filename = require('node:module').createRequire(jsdom).resolve('parse5')
  require.cache[filename] ??= { exports: parse5, loaded: true }
}

module.exports = require('jest-environment-jsdom').TestEnvironment

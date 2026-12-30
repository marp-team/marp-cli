// Preload ESM-only parse5 into the CommonJS cache before jsdom requires it
// TODO: Remove this patch and use `/** @jest-environment jsdom */` when updating Marp CLI to v5 (Support only Node.js 22 or later)
if (!process.features.require_module) {
  require('jiti').createJiti(require.resolve('jsdom'))('parse5')
}

module.exports = require('jest-environment-jsdom').TestEnvironment

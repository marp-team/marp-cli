const autoprefixer = require('autoprefixer')
const postcssUrl = require('postcss-url')

// SVGO's selector dependencies are ESM-only. Load cssnano through jiti if necessary to support ESM
// TODO: Remove this patch when updating Marp CLI to v5 (Support only Node.js 22 or later)
const cssnano = process.features.require_module
  ? require('cssnano')
  : require('jiti').createJiti(__filename)('cssnano')

const plugins = (opts = {}) => {
  const preserveEmptyDefinitions = opts.preserveEmptyDefinitions || false

  return [
    postcssUrl({
      filter: '**/assets/**/*.svg',
      encodeType: 'base64',
      url: 'inline',
    }),
    autoprefixer(),
    cssnano({
      preset: [
        'default',
        { autoprefixer: false, discardEmpty: !preserveEmptyDefinitions },
      ],
    }),
  ]
}

module.exports = Object.assign(() => ({ plugins: plugins() }), { plugins })

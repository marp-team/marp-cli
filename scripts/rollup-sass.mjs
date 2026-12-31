import path from 'node:path'
import { fileURLToPath } from 'node:url'
import autoprefixer from 'autoprefixer'
import cssnano from 'cssnano'
import postcss from 'postcss'
import postcssUrl from 'postcss-url'
import { initAsyncCompiler } from 'sass-embedded'

const keyframesDir = fileURLToPath(
  new URL('../src/engine/transition/keyframes/', import.meta.url)
)

export const sass = () => {
  let compilerPromise

  return {
    name: 'sass',
    async load(id) {
      if (!id.endsWith('.scss')) return null

      // Share one compiler across all SCSS imports in this build
      compilerPromise ??= initAsyncCompiler()
      const compiler = await compilerPromise
      const { css, loadedUrls } = await compiler.compileAsync(id)
      for (const url of loadedUrls) {
        if (url.protocol === 'file:') this.addWatchFile(fileURLToPath(url))
      }

      // Keep empty keyframes in Marp's built-in transitions
      const preserveEmpty = path.normalize(id).startsWith(keyframesDir)
      const result = await postcss([
        postcssUrl({
          filter: '**/assets/**/*.svg',
          encodeType: 'base64',
          url: 'inline',
        }),
        autoprefixer(),
        cssnano({ disable: preserveEmpty ? ['discardEmpty'] : [] }),
      ]).process(css, { from: id })

      for (const message of result.messages) {
        if (message.type === 'dependency') this.addWatchFile(message.file)
        if (message.type === 'warning') this.warn(message.toString())
      }

      return {
        code: `export default ${JSON.stringify(result.css)}`,
        moduleSideEffects: false,
      }
    },
    async buildEnd() {
      const pending = compilerPromise
      compilerPromise = undefined
      const compiler = await pending
      await compiler?.dispose()
    },
  }
}

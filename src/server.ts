/* eslint-disable @typescript-eslint/no-namespace */
import EventEmitter from 'node:events'
import fs from 'node:fs'
import { Server as HttpServer } from 'node:http'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Express, Request, Response } from 'express'
import TypedEmitter from 'typed-emitter'
import favicon from './assets/favicon.png'
import {
  Converter,
  ConvertedCallback,
  ConvertType,
  mimeTypes,
} from './converter'
import { CLIError, CLIErrorCode, error, isError } from './error'
import { File, markdownExtensions } from './file'
import serverIndex from './server/index.pug'
import style from './server/index.scss'
import { WatchNotifier, notifier } from './watcher'

const isWithin = (root: string, target: string) => {
  const relative = path.relative(root, target)
  return (
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

const isMarkdownExt = (filename: string) =>
  markdownExtensions.includes(path.extname(filename).slice(1))

export class Server extends (EventEmitter as new () => TypedEmitter<Server.Events>) {
  readonly converter: Converter
  readonly inputDir: string
  readonly options: Server.Options
  readonly port: number

  directoryIndex: string[]
  httpServer: HttpServer | undefined
  server: Express | undefined

  private static script: string | undefined

  constructor(converter: Converter, opts: Server.Options = {}) {
    super()

    if (!converter.options.inputDir)
      error('Converter have to specify an input directory.')

    this.converter = converter
    this.directoryIndex = opts.directoryIndex || []
    this.inputDir = converter.options.inputDir
    this.options = opts
    this.port = Number.parseInt(process.env.PORT!, 10) || 8080
  }

  async start() {
    await this.setup()

    return new Promise<void>((res, rej) => {
      this.httpServer = this.server!.listen(this.port)

      this.httpServer.on('listening', res)
      this.httpServer.on('error', (err) =>
        (async () => {
          await this.stop()

          if (err['code'] === 'EADDRINUSE') {
            rej(
              new CLIError(
                `Listen port ${this.port} is already used in the other process. Try again after closing the relevant process, or specify another port number through PORT env.`,
                CLIErrorCode.LISTEN_PORT_IS_ALREADY_USED
              )
            )
          } else {
            rej(err)
          }
        })()
      )

      this.httpServer.on('upgrade', (request, socket, head) => {
        if (request.url?.startsWith(`/${WatchNotifier.webSocketEntrypoint}/`)) {
          const ws = notifier.server

          if (ws) {
            ws.handleUpgrade(request, socket, head, (client) => {
              ws.emit('connection', client, request)
            })
            return
          }
        }
        socket.destroy()
      })
    })
  }

  async stop() {
    if (this.httpServer) {
      try {
        await promisify(this.httpServer.close.bind(this.httpServer))()
      } catch (e: unknown) {
        if (!(isError(e) && e.code === 'ERR_SERVER_NOT_RUNNING')) throw e
      }

      this.httpServer = undefined
    }
  }

  private async convertMarkdown(filename: string, query: Request['query']) {
    const type = ((): ConvertType => {
      const queryKeys = Object.keys(query)

      if (queryKeys.includes('pdf')) return ConvertType.pdf
      if (queryKeys.includes('pptx')) return ConvertType.pptx
      if (queryKeys.includes('png')) return ConvertType.png
      if (queryKeys.includes('jpg') || queryKeys.includes('jpeg'))
        return ConvertType.jpeg
      if (queryKeys.includes('txt') || queryKeys.includes('notes'))
        return ConvertType.notes

      return ConvertType.html
    })()

    this.converter.options.output = false
    this.converter.options.pages = false
    this.converter.options.type = type
    this.converter.options.watch = 'server'

    const result = await this.converter.convertFile(new File(filename))
    this.emit('converted', result)

    return { result, type }
  }

  private async loadScript() {
    if (Server.script === undefined) {
      Server.script = (
        await fs.promises.readFile(
          path.resolve(__dirname, './server/server-index.js')
        )
      ).toString()
    }

    return Server.script
  }

  private async preprocess(req: Request, res: Response) {
    // Use the same pathname as the static file and directory middleware.
    let pathname: string
    try {
      pathname = decodeURIComponent(req.path)
    } catch {
      res.sendStatus(400)
      return
    }

    if (pathname.includes('\0')) {
      res.sendStatus(400)
      return
    }

    const response = async (fn: string) => {
      try {
        const { result, type } = await this.convertMarkdown(fn, req.query)

        if (!result.newFile)
          throw new Error('Converter must return a converted file to serve.')

        // Download pptx document as an attachment
        if (type === ConvertType.pptx)
          res.attachment(`${path.basename(fn, path.extname(fn))}.pptx`)

        res.type(mimeTypes[type]).end(result.newFile.buffer)
      } catch (e: unknown) {
        let errorString = 'Internal server error'

        if (isError(e)) {
          this.emit('error', e)
          errorString = e.toString()
        }

        res.status(503).end(errorString)
      }
    }

    const validated = await this.validatePath(pathname)
    if (!validated) {
      res.sendStatus(403)
      return
    }

    if (validated.markdownConvertible) return response(validated.path)

    if (validated.stats?.isDirectory()) {
      for (const name of this.directoryIndex) {
        const index = await this.validatePath(pathname, name)
        if (!index) {
          res.sendStatus(403)
          return
        }
        if (index.markdownConvertible) return response(index.path)
      }

      // express.static implicitly serves index.html for directory requests
      if (
        pathname.endsWith('/') &&
        !(await this.validatePath(pathname, 'index.html'))
      ) {
        res.sendStatus(403)
      }
    }
  }

  private async setup() {
    const [express, serveIndex] = await Promise.all([
      import('express'),
      import('serve-index').then((serveIndex) => serveIndex.default),
    ])

    this.server = express.default()
    this.server
      .get(`/${WatchNotifier.webSocketEntrypoint}/*all`, (_, res) => {
        res.status(426).end('Upgrade Required')
      })
      .get('*all', (req, res, next) =>
        this.preprocess(req, res).then(() => {
          if (!res.writableEnded) next()
        })
      )
      .use(express.static(this.inputDir))
      .use(serveIndex(this.inputDir, { template: this.template.bind(this) }))
  }

  private template(locals, callback) {
    const { directory, path, fileList } = locals
    const files: any[] = []
    ;(async () => {
      const script = await this.loadScript()

      for (const f of fileList) {
        const { name, stat } = f
        const directory = stat?.isDirectory()
        const parent = name === '..' && directory
        const nodeModules = name === 'node_modules' && directory
        const convertible = stat?.isFile() && isMarkdownExt(name)

        files.push({ convertible, directory, name, nodeModules, parent, stat })
      }

      callback(
        null,
        serverIndex({ directory, favicon, files, path, script, style })
      )
    })()
  }

  // A forbidden path must never fall through to express.static or serve-index
  private async validatePath(
    ...segments: string[]
  ): Promise<Server.ValidateResult | null> {
    const root = path.resolve(this.inputDir)
    const target = path.join(root, ...segments)
    if (!isWithin(root, target)) return null

    try {
      // Resolve the real paths of the root and target to prevent directory traversal attacks
      const [realRoot, realTarget] = await Promise.all([
        fs.promises.realpath(root),
        fs.promises.realpath(target),
      ])
      if (!isWithin(realRoot, realTarget)) return null

      const stats = await fs.promises.stat(realTarget)
      return {
        markdownConvertible: stats.isFile() && isMarkdownExt(target),
        path: target,
        stats,
      }
    } catch (error) {
      if (
        isError(error) &&
        (error.code === 'ENOENT' || error.code === 'ENOTDIR')
      ) {
        return { markdownConvertible: false, path: target }
      }
      return null
    }
  }
}

export namespace Server {
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- TypedEmitter requires type definition instead of interface
  export type Events = {
    converted: ConvertedCallback
    error: (err: Error) => void
  }

  export interface Options {
    directoryIndex?: string[]
  }

  export interface ValidateResult {
    path: string
    stats?: fs.Stats
    markdownConvertible: boolean
  }
}

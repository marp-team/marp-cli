import { once } from 'node:events'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Marp } from '@marp-team/marp-core'
import { createDocument } from 'domino'
import express, { application } from 'express'
import type { Express, Request, Response } from 'express'
import request from 'supertest'
import { WebSocket } from 'ws'
import { BrowserManager } from '../src/browser/manager'
import {
  Converter,
  ConvertType,
  ConverterOption,
  ConvertResult,
} from '../src/converter'
import { CLIError } from '../src/error'
import { Server } from '../src/server'
import { ThemeSet } from '../src/theme'
import { WatchNotifier } from '../src/watcher'

jest.mock('express')

describe('Server', () => {
  let browserManager: BrowserManager
  let themeSet: ThemeSet

  beforeAll(() => (browserManager = new BrowserManager()))
  beforeEach(async () => (themeSet = await ThemeSet.initialize([])))
  afterAll(async () => browserManager?.dispose())

  const converter = (opts: Partial<ConverterOption> = {}) =>
    new Converter({
      getBrowserManager: () => browserManager,
      themeSet,
      allowLocalFiles: false,
      engine: Marp,
      globalDirectives: {},
      inputDir: path.resolve(__dirname, '_files'),
      lang: 'en',
      options: {},
      server: true,
      template: 'bare',
      templateOption: {},
      type: ConvertType.html,
      watch: true,
      ...opts,
    })

  it('creates instance from converter', () => {
    const cvt = converter()
    const instance = new Server(cvt)

    expect(instance.converter).toBe(cvt)
    expect(instance.inputDir).toBe(cvt.options.inputDir)
    expect(instance.port).toBe(8080)
    expect(instance.server).toBeUndefined()
  })

  describe('when passed converter has not specified inputDir option', () => {
    it('throws CLIError', () =>
      expect(() => new Server(converter({ inputDir: undefined }))).toThrow(
        CLIError
      ))
  })

  describe('when PORT environment variable is specified', () => {
    beforeEach(() => {
      process.env.PORT = '54321'
    })

    afterEach(() => {
      delete process.env.PORT
    })

    it('uses specified port number to serve', () =>
      expect(new Server(converter()).port).toBe(54321))
  })

  describe('when listener has emitted error', () => {
    const err = new Error('testError')

    beforeEach(() => {
      ;(express as any).__errorOnListening = err
    })

    afterEach(() => {
      ;(express as any).__errorOnListening = undefined
    })

    it('throws error', async () => {
      const server = new Server(converter())
      await expect(server.start()).rejects.toThrow(err)
    })

    describe('with EADDRINUSE code', () => {
      it('throws CLIError', async () => {
        ;(express as any).__errorOnListening = Object.assign(
          new Error('EADDRINUSE'),
          { code: 'EADDRINUSE' }
        )

        const server = new Server(converter())
        await expect(server.start()).rejects.toThrow(CLIError)
      })
    })
  })

  describe('#start', () => {
    it('triggers setup of express server and starts listening', async () => {
      const listen = jest.spyOn(application, 'listen')

      const server = new Server(converter())
      await server.start()

      expect(listen).toHaveBeenCalledWith(8080)
      expect(listen.mock.instances[0]).toBe(server.server)
    })
  })

  describe('Routing', () => {
    const setupServer = async (
      opts: Server.Options = {},
      inputDir?: string
    ): Promise<Server & { server: Express }> => {
      const server: any = new Server(
        converter(inputDir ? { inputDir } : {}),
        opts
      )

      await server.setup() // Setup server without listening
      return server
    }

    describe('when there is request to a served markdown file', () => {
      it('triggers conversion and returns the content of converted HTML', async () => {
        const server = await setupServer()
        const cvt = jest.spyOn(server.converter, 'convertFile')
        const response = await request(server.server).get('/1.md')

        expect(response.status).toBe(200)
        expect(cvt).toHaveBeenCalledTimes(1)

        const ret = await (cvt.mock.results[0].value as Promise<ConvertResult>)
        expect(response.text).toBe(ret.newFile?.buffer?.toString())
      })

      describe('with listening `converted` event', () => {
        it('emits `converted` event after conversion', async () => {
          let ret: string | undefined

          const server = (await setupServer()).on('converted', (converted) => {
            ret = converted.newFile?.buffer?.toString()
          })

          const response = await request(server.server).get('/1.md')
          expect(response.text).toBe(ret)
        })
      })

      describe('with query parameter', () => {
        it('triggers conversion with corresponded type option', async () => {
          const server = await setupServer()

          const convertFileSpy = jest
            .spyOn<any, any>(server.converter, 'convertFile')
            .mockResolvedValue({ newFile: { buffer: 'converted' } })

          try {
            const mdRes = await request(server.server).get('/1.md')
            expect(server.converter.options.type).toBe(ConvertType.html)
            expect(mdRes.type).toBe('text/html')

            const pdfRes = await request(server.server).get('/1.md?pdf')
            expect(server.converter.options.type).toBe(ConvertType.pdf)
            expect(pdfRes.type).toBe('application/pdf')

            const pptxRes = await request(server.server).get('/1.md?pptx')
            expect(server.converter.options.type).toBe(ConvertType.pptx)
            expect(pptxRes.type).toBe(
              'application/vnd.openxmlformats-officedocument.presentationml.presentation'
            )

            // PPTX document is downloaded with a proper filename because it cannot show in browser window.
            expect(pptxRes.header['content-disposition']).toBe(
              'attachment; filename=1.pptx'
            )

            const pngRes = await request(server.server).get('/1.md?png')
            expect(server.converter.options.type).toBe(ConvertType.png)
            expect(pngRes.type).toBe('image/png')

            const jpgRes = await request(server.server).get('/1.md?jpg')
            expect(server.converter.options.type).toBe(ConvertType.jpeg)
            expect(jpgRes.type).toBe('image/jpeg')

            const jpegRes = await request(server.server).get('/1.md?jpeg')
            expect(server.converter.options.type).toBe(ConvertType.jpeg)
            expect(jpegRes.type).toBe('image/jpeg')

            const txtRes = await request(server.server).get('/1.md?txt')
            expect(server.converter.options.type).toBe(ConvertType.notes)
            expect(txtRes.type).toBe('text/plain')

            const notesRes = await request(server.server).get('/1.md?notes')
            expect(server.converter.options.type).toBe(ConvertType.notes)
            expect(notesRes.type).toBe('text/plain')
          } finally {
            convertFileSpy.mockRestore()
          }
        })
      })

      describe('when error raised while converting', () => {
        it('returns 503 with error response and emitting event', async () => {
          const err = new Error('test')
          const event = jest.fn()
          const { server, converter } = (await setupServer()).on('error', event)

          const convertFileSpy = jest
            .spyOn(converter, 'convertFile')
            .mockRejectedValue(err)

          try {
            const response = await request(server).get('/1.md')
            expect(event).toHaveBeenCalledWith(err)
            expect(response.status).toBe(503)
            expect(response.text).toBe('Error: test')
          } finally {
            convertFileSpy.mockRestore()
          }
        })
      })
    })

    describe('when there is request to served directory', () => {
      it('shows the directory index with assigned class by kind', async () => {
        const server = await setupServer()
        const response = await request(server.server).get('/')
        expect(response.status).toBe(200)

        const doc = createDocument(response.text)
        expect(doc.querySelector('h1')?.textContent).toBe('/')
        expect(doc.querySelectorAll('ul#index li')).toHaveLength(9) // Actual file count
        expect(doc.querySelectorAll('ul#index li.directory')).toHaveLength(5) // Directories
        expect(
          doc.querySelectorAll('ul#index li.directory.node-modules')
        ).toHaveLength(1)
        expect(doc.querySelectorAll('ul#index li.convertible')).toHaveLength(3) // Markdown files

        // Link to query parameters
        expect(doc.querySelectorAll('li a[href*="?pdf"]')).toHaveLength(3)
        expect(doc.querySelectorAll('li a[href*="?pptx"]')).toHaveLength(3)
      })

      describe('with specified directoryIndex constructor option', () => {
        it('serves the found convertible markdown', async () => {
          const server = await setupServer({ directoryIndex: ['1.md'] })
          const response = await request(server.server).get('/')

          expect(response.status).toBe(200)

          const doc = createDocument(response.text)
          expect(doc.querySelector('h1')?.textContent).toBe('one')
        })
      })
    })

    describe('when there is request to a static file', () => {
      it('returns the content of static file', async () => {
        const server = await setupServer()
        const response = await request(server.server).get('/4.txt')

        expect(response.status).toBe(200)
        expect(response.text).toContain('four')
      })
    })

    describe('when the requested file is not found', () => {
      it('returns 404', async () => {
        const server = await setupServer()
        const response = await request(server.server).get('/__NOT_FOUND__')

        expect(response.status).toBe(404)
      })
    })

    describe('when there is GET request to a proxy for watch notifier WebSocket', () => {
      it('returns 426', async () => {
        const server = await setupServer()
        const response = await request(server.server).get(
          '/.__marp-cli-watch-notifier__/xxxxxxxx'
        )

        expect(response.status).toBe(426)
        expect(response.text).toBe('Upgrade Required')
      })
    })

    describe('when connected WebSocket client to a proxy for watch notifier', () => {
      let server: Server
      let notifier: WatchNotifier
      let ws: WebSocket | undefined

      beforeEach(async () => {
        ;(express as any).__listenActually = true
        ws = undefined

        // Import fresh server and notifier
        await jest.isolateModulesAsync(async () => {
          server = new (await import('../src/server')).Server(converter())
          notifier = (await import('../src/watcher')).notifier
        })
      })

      afterEach(async () => {
        ws?.close()
        await Promise.all([server.stop(), notifier.stop()])
        ;(express as any).__listenActually = undefined
      })

      const connectWebSocket = async (url: string) => {
        const ws = new WebSocket(url)

        // Wait for establishing or failing WebSocket connection
        return new Promise<WebSocket>((resolve) => {
          ws.addEventListener('open', () => resolve(ws))
          ws.addEventListener('error', () => resolve(ws))
        })
      }

      it('does not open WebSocket connection if watch notifier is not ready', async () => {
        await server.start()

        ws = await connectWebSocket(
          `ws://localhost:${server.port}/.__marp-cli-watch-notifier__/${WatchNotifier.sha256('test.md')}`
        )

        expect([WebSocket.CLOSING, WebSocket.CLOSED]).toContain(ws.readyState)
      })

      it('opens WebSocket connection if watch notifier is ready', async () => {
        await notifier.start()
        await notifier.register('test.md')

        await server.start()

        ws = await connectWebSocket(
          `ws://localhost:${server.port}/.__marp-cli-watch-notifier__/${WatchNotifier.sha256('test.md')}`
        )

        expect(ws.readyState).toBe(WebSocket.OPEN)
      })

      it('closes the WebSocket connection if the identifier is not registered', async () => {
        await notifier.start()
        await server.start()

        ws = await connectWebSocket(
          `ws://localhost:${server.port}/.__marp-cli-watch-notifier__/${WatchNotifier.sha256('test.md')}`
        )

        if (ws.readyState !== WebSocket.CLOSED) await once(ws, 'close')
        expect(ws.readyState).toBe(WebSocket.CLOSED)
      })
    })

    describe('Input directory boundaries', () => {
      let root: string
      let inputDir: string
      let sibling: string

      beforeEach(async () => {
        /**
         * tmp/
         * ├── README.md ❌
         * ├── 4.txt ❌
         * └── test/
         *     ├── slides/ [✅ inputDir]
         *     │   └── 4.txt ✅
         *     └── slides-private/
         *         ├── index.md ❌
         *         └── asset.txt ❌
         */
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'marp-server-'))

        const parent = path.join(root, 'test')
        inputDir = path.join(parent, 'slides')
        sibling = path.join(parent, 'slides-private')

        await fs.mkdir(parent)
        await fs.mkdir(inputDir)
        await fs.mkdir(sibling)

        await fs.writeFile(path.join(root, 'README.md'), '# Outside')
        await fs.writeFile(path.join(root, '4.txt'), 'Outside')
        await fs.writeFile(path.join(inputDir, '4.txt'), 'Inside')
        await fs.writeFile(path.join(sibling, 'index.md'), '# Outside')
        await fs.writeFile(path.join(sibling, 'asset.txt'), 'Outside')
      })

      afterEach(async () => {
        await fs.rm(root, { recursive: true, force: true })
      })

      it.each([
        '/../../README.md',
        '/../../4.txt',
        '/..%2Fslides-private/index.md',
        '/..%2Fslides-private/',
      ])('rejects directory traversal in %s before conversion', async (url) => {
        const server = await setupServer(
          { directoryIndex: ['index.md'] },
          inputDir
        )
        const convert = jest.spyOn(server.converter, 'convertFile')
        const response = await request(server.server).get(url)
        expect(response.status).toBe(403)
        expect(convert).not.toHaveBeenCalled()
      })

      it.each(['/linked/', '/linked/index.md', '/linked/asset.txt'])(
        'rejects a link outside the root at %s',
        async (url) => {
          await fs.symlink(sibling, path.join(inputDir, 'linked'), 'junction')
          const server = await setupServer({}, inputDir)
          const response = await request(server.server).get(url)
          expect(response.status).toBe(403)
        }
      )

      it('checks the configured Markdown index before conversion', async () => {
        await fs.symlink(sibling, path.join(inputDir, 'linked'), 'junction')
        const server = await setupServer(
          { directoryIndex: ['linked/index.md'] },
          inputDir
        )
        const response = await request(server.server).get('/')
        expect(response.status).toBe(403)
      })

      const itExceptWin = process.platform === 'win32' ? it.skip : it
      itExceptWin(
        'checks the implicit static index before serving it',
        async () => {
          await fs.symlink(
            path.join(sibling, 'asset.txt'),
            path.join(inputDir, 'index.html')
          )
          const server = await setupServer({}, inputDir)
          const response = await request(server.server).get('/')
          expect(response.status).toBe(403)
        }
      )

      it('allows nested files under a symlinked input directory and decodes once', async () => {
        const link = path.join(root, 'link')
        await fs.symlink(inputDir, link, 'junction')
        const dir = path.join(inputDir, '100%')
        await fs.mkdir(dir)
        await fs.writeFile(path.join(dir, 'index.md'), '# Inside')
        const server = await setupServer({ directoryIndex: ['index.md'] }, link)
        const response = await request(server.server)
          .get('/100%25/')
          .expect(200)
        const doc = createDocument(response.text)
        expect(doc.querySelector('h1')?.textContent).toBe('Inside')
      })

      it('forbids access when realpath fails with a permission error', async () => {
        const server = await setupServer({}, inputDir)
        const realpath = jest
          .spyOn(fs, 'realpath')
          .mockRejectedValueOnce(Object.assign(new Error(), { code: 'EACCES' }))

        try {
          const response = await request(server.server).get('/4.txt')
          expect(response.status).toBe(403)
        } finally {
          realpath.mockRestore()
        }
      })

      it('returns 400 when preprocessing cannot decode the path', async () => {
        // Express normally rejects malformed escapes before calling preprocess
        const server = new Server(converter())
        const sendStatus = jest.fn()
        await server['preprocess'](
          { path: '/bad%ZZ.md' } as Request,
          { sendStatus } as unknown as Response
        )
        expect(sendStatus).toHaveBeenCalledWith(400)
      })

      it.each(['/bad%ZZ.md', '/bad%00.md'])(
        'rejects an invalid path at %s',
        async (url) => {
          const server = await setupServer({}, inputDir)
          const response = await request(server.server).get(url)
          expect(response.status).toBe(400)
        }
      )
    })
  })
})

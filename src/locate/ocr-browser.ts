// Tesseract.js in the browser, self-hosted: the worker, the WebAssembly core
// and the English model are served from /tesseract/ (copied out of
// node_modules by vite.config.ts), so scanning works without a CDN and, after
// the first load, without signal. The model is cached in the phone's storage.
import { createWorker, OEM, type Worker } from 'tesseract.js'
import { charWhitelist, readPlaque, readSign, type Gray, type PlaqueRead, type Sign, type SignRead } from './plaque.ts'

export interface PlaqueReader {
  read(frame: Gray): Promise<PlaqueRead>
  /** Word signs ("ELEVATOR TWO"); only if `signs` were given. */
  readSign(frame: Gray): Promise<SignRead>
  terminate(): Promise<void>
}

export async function createPlaqueReader(rooms: readonly string[], onProgress?: (p: number, status: string) => void, signs: readonly Sign[] = []): Promise<PlaqueReader> {
  const base = new URL(`${import.meta.env.BASE_URL}tesseract/`, location.href).href
  const worker: Worker = await createWorker('eng', OEM.LSTM_ONLY, {
    workerPath: `${base}worker.min.js`,
    corePath: `${base}core/`,
    langPath: `${base}lang`,
    gzip: true,
    logger: (m) => onProgress?.(m.progress ?? 0, m.status ?? ''),
  })
  await worker.setParameters({
    tessedit_pageseg_mode: '7' as never,   // one line of text
    tessedit_char_whitelist: charWhitelist(rooms),
    user_defined_dpi: '300',
  })
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  // Word signs get their own worker, allowed any capital letter or digit.
  let words: Worker | null = null
  if (signs.length) {
    words = await createWorker('eng', OEM.LSTM_ONLY, { workerPath: `${base}worker.min.js`, corePath: `${base}core/`, langPath: `${base}lang`, gzip: true })
    await words.setParameters({ tessedit_pageseg_mode: '7' as never, tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', user_defined_dpi: '300' })
  }
  const readLine = async (line: Gray, w: Worker = worker) => {
    canvas.width = line.w; canvas.height = line.h
    const img = ctx.createImageData(line.w, line.h)
    for (let i = 0, j = 0; i < line.d.length; i++, j += 4) { img.data[j] = img.data[j + 1] = img.data[j + 2] = line.d[i]; img.data[j + 3] = 255 }
    ctx.putImageData(img, 0, 0)
    const r = await w.recognize(canvas)
    return r.data.text
  }
  return {
    read: (frame) => readPlaque(frame, rooms, (l) => readLine(l)),
    readSign: async (frame) => (words ? readSign(frame, signs, (l) => readLine(l, words!)) : { node: null, line: null, readings: [] }),
    terminate: async () => { await worker.terminate(); await words?.terminate() },
  }
}

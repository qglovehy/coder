import { load } from 'cheerio'
import yauzl from 'yauzl'

const maxSlideBytes = 4 * 1024 * 1024
const maxSlideXmlBytes = 16 * 1024 * 1024

/** Read the searchable text of PPTX slide parts without extracting files.
 * @param {string} path Staged presentation attachment.
 * @returns {Promise<string>} Text grouped by slide part number.
 */
export function readPresentationText(path) {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true }, (error, zip) => {
      if (error) {
        reject(error)

        return
      }

      const slides = new Map()
      let xmlBytes = 0

      /** Close the archive before reporting unreadable input.
       * @param {Error} cause Extraction failure.
       */
      const fail = (cause) => {
        zip.close()

        reject(cause)
      }

      if (zip.entryCount > 20_000) {
        fail(new Error('演示文稿包含过多文件'))

        return
      }

      zip.once('error', fail)

      zip.once('end', () => {
        resolve(
          [...slides]
            .sort(([a], [b]) => a - b)
            .map(([number, text]) => '幻灯片文件 slide' + number + '\n' + text)
            .join('\n\n'),
        )
      })

      zip.on('entry', (entry) => {
        const match = new RegExp('^ppt/slides/slide([1-9]\\d*)\\.xml$').exec(
          entry.fileName,
        )

        if (!match) {
          zip.readEntry()

          return
        }

        const number = Number(match[1])

        xmlBytes += entry.uncompressedSize

        if (
          entry.uncompressedSize > maxSlideBytes ||
          xmlBytes > maxSlideXmlBytes ||
          !Number.isSafeInteger(number) ||
          slides.has(number)
        ) {
          fail(new Error('演示文稿超出读取范围或包含重复幻灯片'))

          return
        }

        zip.openReadStream(entry, (cause, stream) => {
          if (cause) {
            fail(cause)

            return
          }

          const chunks = []

          stream.on('data', (chunk) => chunks.push(chunk))

          stream.once('error', fail)

          stream.once('end', () => {
            try {
              const xml = load(Buffer.concat(chunks).toString('utf8'), {
                xml: true,
              })
              const text = xml('a\\:p')
                .map((_, paragraph) => xml(paragraph).find('a\\:t').text())
                .get()
                .join('\n')
                .trim()

              if (text) {
                slides.set(number, text)
              }

              zip.readEntry()
            } catch (parseError) {
              fail(parseError)
            }
          })
        })
      })

      zip.readEntry()
    })
  })
}

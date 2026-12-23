import yauzl from 'yauzl'

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

/** Read bounded paragraph text from a DOCX main document without unpacking any files.
 * @param {string} path Private staged Word file.
 * @returns {Promise<string>} Extracted paragraph text.
 */
export function readWordText(path) {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true }, (error, zip) => {
      if (error) {
        reject(error)

        return
      }

      zip.once('error', reject)

      zip.once('end', () => resolve(''))

      if (zip.entryCount > 20_000) {
        zip.close()

        resolve('')

        return
      }

      zip.on('entry', (entry) => {
        if (entry.fileName !== 'word/document.xml') {
          zip.readEntry()

          return
        }

        if (entry.uncompressedSize > 4 * 1024 * 1024) {
          zip.close()

          resolve('')

          return
        }

        zip.openReadStream(entry, (cause, stream) => {
          if (cause) {
            zip.close()

            reject(cause)

            return
          }

          const chunks = []

          stream.on('data', (chunk) => chunks.push(chunk))

          stream.once('error', (failure) => {
            zip.close()

            reject(failure)
          })

          stream.once('end', () => {
            zip.close()
            const xml = Buffer.concat(chunks).toString('utf8')
            const text = [
              ...xml.matchAll(
                new RegExp(
                  '<w:t(?:\\s[^>]*)?>([^<]*)<\\/w:t>|<\\/w:p>|<w:(?:tab|br)\\b[^>]*\\/>',
                  'g',
                ),
              ),
            ]
              .map(
                ([tag, value]) =>
                  value ?? (tag.startsWith('<w:tab') ? '\t' : '\n'),
              )
              .join('')
              .replace(
                new RegExp('&(amp|lt|gt|quot|apos|#x[\\da-fA-F]+|#\\d+);', 'g'),
                (_, entity) => {
                  if (Object.hasOwn(entities, entity)) {
                    return entities[entity]
                  }

                  const char = entity.startsWith('#x')
                    ? Number.parseInt(entity.slice(2), 16)
                    : Number(entity.slice(1))

                  return char > 0 && char <= 0x10ffff
                    ? String.fromCodePoint(char)
                    : ''
                },
              )

            resolve(text)
          })
        })
      })

      zip.readEntry()
    })
  })
}

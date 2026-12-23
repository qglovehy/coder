import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Generate a native x64 wizard using standard NSIS controls.
 * @param staging Isolated build directory containing the payload and tools.
 * @param configuration Validated product identity and version.
 * @param root Workspace containing the application icon.
 */
export function prepareX64InstallerTemplate(staging, configuration, root) {
  const project = join(staging, 'SetupScripts/coder-x64')
  const defines = Object.entries({
    PRODUCT_NAME: configuration.name,
    PRODUCT_PATHNAME: configuration.appId,
    PRODUCT_VERSION: configuration.version,
    PRODUCT_PUBLISHER: configuration.publisher,
    INSTALL_APPEND_PATH: configuration.directoryName,
    CODER_ICON: join(root, 'scripts/assets/coder-logo.ico').replaceAll(
      '$',
      '$$',
    ),
  })
    .map(([name, value]) => `!define ${name} "${value}"`)
    .join('\n')

  mkdirSync(project, { recursive: true })

  writeFileSync(
    join(project, 'soft_setup.nsi'),
    defines +
      '\n' +
      readFileSync(
        new URL('./windows-x64-installer.nsi', import.meta.url),
        'utf8',
      ),
  )

  return { project }
}

/** Generate the toolkit's native NSIS extraction mode with per-file progress.
 * @param directory Prepared Windows payload directory.
 * @param options Runtime replacement policy.
 */
export function nativePayloadScript(directory, options = {}) {
  const files = []

  /** Collect payload files in stable order.
   * @param current Directory being scanned.
   * @param prefix Relative directory prefix within the payload.
   */
  function collect(current, prefix = '') {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort(
      (a, b) => a.name.localeCompare(b.name, 'en'),
    )) {
      const relative = prefix + entry.name

      if (entry.isSymbolicLink()) {
        throw new Error(
          'Installer payload cannot include file links: ' + relative,
        )
      }

      if (entry.isDirectory()) {
        collect(join(current, entry.name), relative + '/')
      } else {
        files.push(relative)
      }
    }
  }

  collect(directory)
  const lines = []
  let previousFolder

  for (const [index, file] of files.entries()) {
    const slash = file.lastIndexOf('/')
    const folder =
      slash < 0
        ? ''
        : file.slice(0, slash).replaceAll('/', '\\').replaceAll('$', '$$')

    if (folder !== previousFolder) {
      lines.push('SetOutPath "$INSTDIR' + (folder ? '\\' + folder : '') + '"')

      previousFolder = folder
    }

    const extract = `File "${join(directory, file).replaceAll('$', '$$')}"`

    if (
      options.allowExistingNode !== false &&
      file.toLowerCase() === 'runtime/node/node.exe'
    ) {
      lines.push(
        'SetOverwrite try',
        'ClearErrors',
        extract,
        'SetOverwrite on',
        'IfErrors 0 coder_node_extracted',
        'IfFileExists "$OUTDIR\\node.exe\\*.*" coder_node_required',
        'IfFileExists "$OUTDIR\\node.exe" 0 coder_node_required',
        'DetailPrint "Keeping the existing Node runtime; it could not be replaced."',
        'ClearErrors',
        'Goto coder_node_extracted',
        'coder_node_required:',
        extract,
        'coder_node_extracted:',
      )
    } else {
      lines.push(extract)
    }

    lines.push(
      `Push ${files.length}`,
      `Push ${index + 1}`,
      'Call ExtractCallback',
    )
  }

  return lines.join('\n') + '\n'
}

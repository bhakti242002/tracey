// Turn a drop or a file/folder picker into a list of files. Dropped folders are walked (a few levels
// deep, like a Claude Code project folder) and only their .jsonl files are kept; files picked or
// dropped directly are kept whatever their name, since Tracey validates by content.

export interface Picked {
  files: File[]
  /** True when any folder was involved: then only .jsonl files were collected. */
  fromFolder: boolean
  /** The folder's name when exactly one folder was dropped or picked. */
  folderName: string | null
}

const MAX_DEPTH = 3
const isJsonl = (name: string) => name.toLowerCase().endsWith('.jsonl')

function fileOf(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject))
}

async function readAll(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader()
  const out: FileSystemEntry[] = []
  // readEntries returns results in batches; an empty batch means done.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
    if (!batch.length) return out
    out.push(...batch)
  }
}

async function walk(dir: FileSystemDirectoryEntry, depth: number, files: File[]) {
  for (const e of await readAll(dir)) {
    if (e.isFile && isJsonl(e.name)) files.push(await fileOf(e as FileSystemFileEntry))
    else if (e.isDirectory && depth < MAX_DEPTH) await walk(e as FileSystemDirectoryEntry, depth + 1, files)
  }
}

/** Read everything from a drop. Call synchronously inside the drop handler: the DataTransfer expires after it. */
export function filesFromDrop(dt: DataTransfer): Promise<Picked> {
  // Grab entries and files now; both are gone once the event handler returns.
  const entries = [...dt.items].filter((i) => i.kind === 'file').map((i) => i.webkitGetAsEntry?.() ?? null)
  const plain = [...dt.files]
  const dirs = entries.filter((e): e is FileSystemDirectoryEntry => !!e?.isDirectory)
  if (!dirs.length) return Promise.resolve({ files: plain, fromFolder: false, folderName: null })
  return (async () => {
    const files: File[] = []
    for (const e of entries) {
      if (e?.isDirectory) await walk(e as FileSystemDirectoryEntry, 0, files)
      else if (e?.isFile && isJsonl(e.name)) files.push(await fileOf(e as FileSystemFileEntry))
    }
    return { files, fromFolder: true, folderName: dirs.length === 1 ? dirs[0].name : null }
  })()
}

/** Files from <input type="file" webkitdirectory>: keep .jsonl files within MAX_DEPTH of the chosen folder. */
export function filesFromFolderInput(list: FileList | null): Picked {
  const all = [...(list ?? [])]
  const folderName = all[0]?.webkitRelativePath.split('/')[0] || null
  const files = all.filter((f) => isJsonl(f.name) && f.webkitRelativePath.split('/').length - 2 <= MAX_DEPTH)
  return { files, fromFolder: true, folderName }
}

interface CapacitorFileInfo {
  name: string;
  type?: 'file' | 'directory' | string;
  size?: number;
  uri?: string;
}

interface CapacitorFilesystemPlugin {
  readdir: (options: {
    path: string;
    directory?: string;
  }) => Promise<{ files: Array<CapacitorFileInfo | string> }>;
  readFile: (options: {
    path: string;
    directory?: string;
    encoding?: string;
  }) => Promise<{ data: string | Blob }>;
}

interface CapacitorFilePickerPlugin {
  pickDirectory?: (options?: {
    multiple?: boolean;
  }) => Promise<{ path?: string; uri?: string }>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: {
    FilePicker?: CapacitorFilePickerPlugin;
    Filesystem?: CapacitorFilesystemPlugin;
  };
}

const IMPORTABLE_EXT_REGEX =
  /\.(mp3|m4a|mp4|aac|alac|flac|wav|wave|aiff|aif|aifc|ogg|oga|opus|webm|lrc|ttml)$/i;

function getMimeTypeForFilename(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4') || lower.endsWith('.alac')) {
    return 'audio/mp4';
  }
  if (lower.endsWith('.aac')) return 'audio/aac';
  if (lower.endsWith('.flac')) return 'audio/flac';
  if (lower.endsWith('.wav') || lower.endsWith('.wave')) return 'audio/wav';
  if (lower.endsWith('.aiff') || lower.endsWith('.aif') || lower.endsWith('.aifc')) {
    return 'audio/aiff';
  }
  if (lower.endsWith('.ogg') || lower.endsWith('.oga')) return 'audio/ogg';
  if (lower.endsWith('.opus')) return 'audio/opus';
  if (lower.endsWith('.webm')) return 'audio/webm';
  if (lower.endsWith('.ttml')) return 'application/ttml+xml';
  if (lower.endsWith('.lrc')) return 'text/plain';
  return 'application/octet-stream';
}

function base64ToUint8Array(base64: string): Uint8Array {
  // Handle data URI prefixes if present
  const clean = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binaryStr = atob(clean);
  const len = binaryStr.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  return bytes;
}

function joinNativePath(basePath: string, childName: string): string {
  if (!basePath) return childName;
  const cleanBase = basePath.endsWith('/') ? basePath.slice(0, -1) : basePath;
  const cleanChild = childName.startsWith('/') ? childName.slice(1) : childName;
  return `${cleanBase}/${cleanChild}`;
}

export function isNativeFolderPickerAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!cap?.isNativePlatform?.()) return false;
  return Boolean(cap.Plugins?.FilePicker?.pickDirectory && cap.Plugins?.Filesystem?.readdir && cap.Plugins?.Filesystem?.readFile);
}

/**
 * Opens Capacitor FilePicker.pickDirectory() on native iOS, recursively walks the picked folder
 * with Filesystem.readdir(), reads supported audio + .lrc/.ttml files via Filesystem.readFile(),
 * and converts them into standard Web File objects.
 */
export async function pickNativeFolderFiles(
  onProgress?: (status: string) => void,
): Promise<{ cancelled: boolean; files: File[] }> {
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  const filePicker = cap?.Plugins?.FilePicker;
  const filesystem = cap?.Plugins?.Filesystem;

  if (!filePicker?.pickDirectory || !filesystem?.readdir || !filesystem?.readFile) {
    throw new Error('Capacitor FilePicker or Filesystem plugin is unavailable.');
  }

  let dirResult: { path?: string; uri?: string } | undefined;
  try {
    dirResult = await filePicker.pickDirectory();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/cancel|abort|dismiss/i.test(msg)) {
      return { cancelled: true, files: [] };
    }
    throw err;
  }

  const rootPath = dirResult?.path || dirResult?.uri;
  if (!rootPath) {
    return { cancelled: true, files: [] };
  }

  const discoveredFilePaths: Array<{ name: string; path: string }> = [];

  const walkDirectory = async (dirPath: string): Promise<void> => {
    const res = await filesystem.readdir({ path: dirPath });
    const entries = Array.isArray(res?.files) ? res.files : [];

    for (const entry of entries) {
      const name = typeof entry === 'string' ? entry : entry.name;
      if (!name || name.startsWith('.')) continue;

      const entryType = typeof entry === 'string' ? undefined : entry.type;
      const childPath =
        typeof entry !== 'string' && entry.uri
          ? entry.uri
          : joinNativePath(dirPath, name);

      if (entryType === 'directory') {
        await walkDirectory(childPath);
        continue;
      }

      if (IMPORTABLE_EXT_REGEX.test(name)) {
        discoveredFilePaths.push({ name, path: childPath });
        continue;
      }

      // If entry type wasn't provided by the bridge and it has no extension, try recursing as directory
      if (!entryType && !/\.[a-z0-9]{1,5}$/i.test(name)) {
        try {
          await walkDirectory(childPath);
        } catch {
          // Not a readable subdirectory
        }
      }
    }
  };

  onProgress?.('Scanning folder…');
  await walkDirectory(rootPath);

  if (discoveredFilePaths.length === 0) {
    return { cancelled: false, files: [] };
  }

  const files: File[] = [];
  for (let i = 0; i < discoveredFilePaths.length; i++) {
    const item = discoveredFilePaths[i];
    onProgress?.(`Reading files (${i + 1} of ${discoveredFilePaths.length})…`);
    try {
      const readRes = await filesystem.readFile({ path: item.path });
      const mimeType = getMimeTypeForFilename(item.name);

      if (readRes?.data instanceof Blob) {
        files.push(new File([readRes.data], item.name, { type: mimeType }));
      } else if (typeof readRes?.data === 'string' && readRes.data.length > 0) {
        const bytes = base64ToUint8Array(readRes.data);
        const blobPart = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer;
        files.push(new File([blobPart], item.name, { type: mimeType }));
      }
    } catch {
      // Skip unreadable file and continue importing remaining files
    }
  }

  return { cancelled: false, files };
}

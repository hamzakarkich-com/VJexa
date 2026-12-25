/**
 * Zero-dependency pure TypeScript ZIP (STORE mode, UTF-8) exporter for bundling
 * VJexa show.json together with all available media files into one portable archive.
 * Already-compressed videos and images store instantaneously without CPU stalls.
 */

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear());
  const time =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((Math.floor(date.getSeconds() / 2)) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { time, date: dosDate };
}

export function sanitizeArchiveFilename(name: string): string {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || 'file';
}

const MAX_ZIP_UINT32 = 0xffffffff;
const MAX_ZIP_ENTRIES = 0xffff;
const ZIP_LOCAL_HEADER_BASE = 30;
const ZIP_CENTRAL_HEADER_BASE = 46;
const ZIP_EOCD_BYTES = 22;

/** Warn operator before building in-memory archives larger than 256 MiB. */
export const ZIP_WARN_TOTAL_BYTES = 256 * 1024 * 1024;
/** Default in-memory bundle safety cap (512 MiB) to reduce WebView2/browser OOM risk. */
export const DEFAULT_MAX_ZIP_BYTES = 512 * 1024 * 1024;

export interface ZipSizeEstimate {
  entryCount: number;
  payloadBytes: number;
  estimatedTotalBytes: number;
}

export interface ZipPreflightAsset {
  name: string;
  sizeBytes?: number;
}

export interface ZipPreflightOptions {
  /** Maximum permitted archive byte size (defaults to DEFAULT_MAX_ZIP_BYTES, capped at ZIP32 4 GiB). */
  maxBytes?: number;
  /** Threshold above which a warning is surfaced before packing starts. */
  warnBytes?: number;
  /** Estimated metadata overhead bytes (e.g., show.json + README.txt). */
  overheadBytes?: number;
}

export interface ZipPreflightResult {
  ok: boolean;
  knownTotalBytes: number;
  unknownSizeCount: number;
  estimatedArchiveBytes: number;
  maxBytes: number;
  warning?: string;
  error?: string;
}

export interface CreateZipOptions {
  /** Optional archive byte cap (defaults to ZIP32 4 GiB max). */
  maxBytes?: number;
}

function formatMiB(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  return mib >= 100 ? `${Math.round(mib)} MiB` : `${mib.toFixed(1)} MiB`;
}

/**
 * Estimates the exact STORE-mode ZIP32 byte footprint for a set of entries.
 */
export function estimateZipArchiveSize(
  entries: Array<{ name: string; sizeBytes: number }>
): ZipSizeEstimate {
  const encoder = new TextEncoder();
  let payloadBytes = 0;
  let estimatedTotalBytes = ZIP_EOCD_BYTES;

  for (const entry of entries) {
    const cleanName = entry.name.replace(/^\/+/, '');
    const nameLen = encoder.encode(cleanName).byteLength;
    const size = Math.max(0, Math.floor(entry.sizeBytes || 0));
    payloadBytes += size;
    estimatedTotalBytes +=
      ZIP_LOCAL_HEADER_BASE + nameLen + size + ZIP_CENTRAL_HEADER_BASE + nameLen;
  }

  return {
    entryCount: entries.length,
    payloadBytes,
    estimatedTotalBytes,
  };
}

/**
 * Validates archive count and known size against configurable safety limits before
 * fetching media buffers into memory. Note: this exporter builds the ZIP in memory
 * (STORE mode, non-streaming), so large bundles must be bounded carefully.
 */
export function preflightZipExport(
  assets: ZipPreflightAsset[],
  options: ZipPreflightOptions = {}
): ZipPreflightResult {
  const requestedMax = options.maxBytes ?? DEFAULT_MAX_ZIP_BYTES;
  const maxBytes = Math.min(MAX_ZIP_UINT32, Math.max(1024, Math.floor(requestedMax)));
  const warnBytes = Math.min(maxBytes, Math.max(0, Math.floor(options.warnBytes ?? ZIP_WARN_TOTAL_BYTES)));
  const overheadBytes = Math.max(0, Math.floor(options.overheadBytes ?? 4096));

  // +2 accounts for show.json and README.txt
  const projectedEntries = assets.length + 2;
  if (projectedEntries > MAX_ZIP_ENTRIES) {
    return {
      ok: false,
      knownTotalBytes: 0,
      unknownSizeCount: 0,
      estimatedArchiveBytes: overheadBytes,
      maxBytes,
      error: `Show bundle exceeds the maximum ZIP entry count (${MAX_ZIP_ENTRIES}).`,
    };
  }

  let unknownSizeCount = 0;
  let knownTotalBytes = 0;
  const sizedEntries: Array<{ name: string; sizeBytes: number }> = [
    { name: 'show.json', sizeBytes: overheadBytes },
    { name: 'README.txt', sizeBytes: 512 },
  ];

  for (const asset of assets) {
    if (typeof asset.sizeBytes === 'number' && Number.isFinite(asset.sizeBytes) && asset.sizeBytes >= 0) {
      knownTotalBytes += Math.floor(asset.sizeBytes);
      sizedEntries.push({ name: `media/${sanitizeArchiveFilename(asset.name)}`, sizeBytes: asset.sizeBytes });
    } else {
      unknownSizeCount += 1;
      sizedEntries.push({ name: `media/${sanitizeArchiveFilename(asset.name)}`, sizeBytes: 0 });
    }
  }

  const estimate = estimateZipArchiveSize(sizedEntries);
  if (estimate.estimatedTotalBytes > MAX_ZIP_UINT32) {
    return {
      ok: false,
      knownTotalBytes,
      unknownSizeCount,
      estimatedArchiveBytes: estimate.estimatedTotalBytes,
      maxBytes,
      error: `Show bundle (~${formatMiB(estimate.estimatedTotalBytes)}) exceeds the 4 GiB ZIP32 limit. Save show.json next to your media folder instead.`,
    };
  }

  if (estimate.estimatedTotalBytes > maxBytes) {
    return {
      ok: false,
      knownTotalBytes,
      unknownSizeCount,
      estimatedArchiveBytes: estimate.estimatedTotalBytes,
      maxBytes,
      error: `Show bundle (~${formatMiB(estimate.estimatedTotalBytes)}) exceeds the ${formatMiB(maxBytes)} in-memory safety limit. Save show.json next to your media folder or remove large videos before packing.`,
    };
  }

  let warning: string | undefined;
  if (estimate.estimatedTotalBytes >= warnBytes) {
    warning = `Large bundle (~${formatMiB(estimate.estimatedTotalBytes)}): VJexa packs ZIP files in memory, so export may take a moment.`;
  } else if (unknownSizeCount > 0) {
    warning = `${unknownSizeCount} file${unknownSizeCount === 1 ? '' : 's'} had unknown size; total bundle size will be checked while packing.`;
  }

  return {
    ok: true,
    knownTotalBytes,
    unknownSizeCount,
    estimatedArchiveBytes: estimate.estimatedTotalBytes,
    maxBytes,
    warning,
  };
}

export function createZipBlob(entries: ZipEntryInput[], options: CreateZipOptions = {}): Blob {
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new RangeError(`ZIP archive exceeds maximum entry count (${MAX_ZIP_ENTRIES}).`);
  }

  const maxBytes = Math.min(
    MAX_ZIP_UINT32,
    Math.max(ZIP_EOCD_BYTES, Math.floor(options.maxBytes ?? MAX_ZIP_UINT32))
  );

  const encoder = new TextEncoder();
  const parts: BlobPart[] = [];
  const centralRecords: Uint8Array[] = [];
  let offset = 0;
  let centralSize = 0;
  const { time, date } = dosDateTime();

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name.replace(/^\/+/, ''));
    if (nameBytes.length > MAX_ZIP_ENTRIES) {
      throw new RangeError(`ZIP entry filename is too long: ${entry.name}`);
    }
    const data = entry.data;
    const size = data.byteLength;
    const localHeaderLen = ZIP_LOCAL_HEADER_BASE + nameBytes.length;
    const centralHeaderLen = ZIP_CENTRAL_HEADER_BASE + nameBytes.length;

    if (size > MAX_ZIP_UINT32 || offset + localHeaderLen + size > MAX_ZIP_UINT32) {
      throw new RangeError(
        'Show bundle exceeds the 4 GiB ZIP32 limit. Export fewer or smaller media files.'
      );
    }
    if (offset + localHeaderLen + size + centralSize + centralHeaderLen + ZIP_EOCD_BYTES > maxBytes) {
      throw new RangeError(
        `Show bundle exceeds the ${formatMiB(maxBytes)} in-memory safety limit. Export fewer or smaller media files.`
      );
    }

    const sum = crc32(data);

    // Local file header (30 bytes + filename)
    const local = new Uint8Array(localHeaderLen);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 flag
    lv.setUint16(8, 0, true); // STORE method
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, ZIP_LOCAL_HEADER_BASE);

    parts.push(local, data as Uint8Array<ArrayBuffer>);

    // Central directory header (46 bytes + filename)
    const central = new Uint8Array(centralHeaderLen);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, ZIP_CENTRAL_HEADER_BASE);
    centralRecords.push(central);

    offset += localHeaderLen + size;
    centralSize += centralHeaderLen;
  }

  for (const rec of centralRecords) {
    parts.push(rec as Uint8Array<ArrayBuffer>);
  }
  if (offset + centralSize + ZIP_EOCD_BYTES > MAX_ZIP_UINT32) {
    throw new RangeError(
      'Show bundle exceeds the 4 GiB ZIP32 limit. Export fewer or smaller media files.'
    );
  }

  // End of central directory (22 bytes)
  const end = new Uint8Array(ZIP_EOCD_BYTES);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);
  parts.push(end);

  const blob = new Blob(parts, { type: 'application/zip' });
  // Drop temporary JS references immediately after creating the Blob
  parts.length = 0;
  centralRecords.length = 0;
  return blob;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const safeName = filename.endsWith('.zip') ? filename : `${filename}.zip`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Delay revocation so large archives finish handing off to the download manager in WebView2
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

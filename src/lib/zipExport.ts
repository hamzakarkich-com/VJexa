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

export function createZipBlob(entries: ZipEntryInput[]): Blob {
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new RangeError(`ZIP archive exceeds maximum entry count (${MAX_ZIP_ENTRIES}).`);
  }

  const encoder = new TextEncoder();
  const parts: BlobPart[] = [];
  const centralRecords: Uint8Array[] = [];
  let offset = 0;
  const { time, date } = dosDateTime();

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name.replace(/^\/+/, ''));
    if (nameBytes.length > MAX_ZIP_ENTRIES) {
      throw new RangeError(`ZIP entry filename is too long: ${entry.name}`);
    }
    const data = entry.data;
    const size = data.byteLength;
    const localHeaderLen = 30 + nameBytes.length;
    if (size > MAX_ZIP_UINT32 || offset + localHeaderLen + size > MAX_ZIP_UINT32) {
      throw new RangeError(
        'Show bundle exceeds the 4 GiB ZIP32 limit. Export fewer or smaller media files.'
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
    local.set(nameBytes, 30);

    parts.push(local, data as Uint8Array<ArrayBuffer>);

    // Central directory header (46 bytes + filename)
    const central = new Uint8Array(46 + nameBytes.length);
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
    central.set(nameBytes, 46);
    centralRecords.push(central);

    offset += localHeaderLen + size;
  }

  let centralSize = 0;
  for (const rec of centralRecords) {
    parts.push(rec as Uint8Array<ArrayBuffer>);
    centralSize += rec.byteLength;
  }
  if (offset + centralSize > MAX_ZIP_UINT32) {
    throw new RangeError(
      'Show bundle exceeds the 4 GiB ZIP32 limit. Export fewer or smaller media files.'
    );
  }

  // End of central directory (22 bytes)
  const end = new Uint8Array(22);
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

  return new Blob(parts, { type: 'application/zip' });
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
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

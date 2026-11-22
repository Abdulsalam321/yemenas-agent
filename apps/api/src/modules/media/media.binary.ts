export type DetectedMediaType = {
  mediaType: 'image' | 'video';
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'video/mp4' | 'video/webm';
  ext: string;
};

/**
 * Zero-trust Magic-Byte MIME detection (BR-CNT-04).
 * Never relies on client filename extensions or Content-Type headers.
 */
export function detectMediaByMagicBytes(buf: Buffer): DetectedMediaType | null {
  if (buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mediaType: 'image', mimeType: 'image/jpeg', ext: 'jpg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mediaType: 'image', mimeType: 'image/png', ext: 'png' };
  }

  // WebP: RIFF....WEBP
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mediaType: 'image', mimeType: 'image/webp', ext: 'webp' };
  }

  // MP4 / ISO BMFF: ....ftyp
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    return { mediaType: 'video', mimeType: 'video/mp4', ext: 'mp4' };
  }

  // WebM / EBML: 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { mediaType: 'video', mimeType: 'video/webm', ext: 'webm' };
  }

  return null;
}

/**
 * Strips EXIF, GPS, XMP, ICC, and text/comment metadata segments from JPEG/PNG/WebP binaries.
 * Ensures zero GPS/camera metadata leakage (Privacy by Design, BR-CNT-04).
 */
export function stripImageMetadata(
  buf: Buffer,
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp',
): { buffer: Buffer; stripped: boolean } {
  if (mimeType === 'image/jpeg') {
    return { buffer: stripJpegMetadata(buf), stripped: true };
  }
  if (mimeType === 'image/png') {
    return { buffer: stripPngMetadata(buf), stripped: true };
  }
  return { buffer: stripWebpMetadata(buf), stripped: true };
}

function stripJpegMetadata(buf: Buffer): Buffer {
  const parts: Buffer[] = [buf.subarray(0, 2)]; // SOI (FF D8)
  let offset = 2;

  while (offset + 1 < buf.length) {
    if (buf[offset] !== 0xff) {
      parts.push(buf.subarray(offset));
      break;
    }
    // Skip fill FF bytes
    while (offset < buf.length && buf[offset] === 0xff) offset++;
    if (offset >= buf.length) break;

    const marker = buf[offset];
    offset++;

    // EOI (D9)
    if (marker === 0xd9) {
      parts.push(Buffer.from([0xff, 0xd9]));
      break;
    }

    // Standalone markers without length (RST0..RST7, TEM)
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      parts.push(Buffer.from([0xff, marker]));
      continue;
    }

    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) {
      parts.push(buf.subarray(offset - 2));
      break;
    }

    // SOS (DA): keep header + entire compressed image entropy scan to end of file
    if (marker === 0xda) {
      parts.push(Buffer.from([0xff, marker]));
      parts.push(buf.subarray(offset));
      break;
    }

    // Strip APP1..APP15 (E1..EF: EXIF/GPS/XMP/IPTC/ICC) and COM (FE: comments); keep APP0 (JFIF) & image tables
    const isMetadataSegment = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!isMetadataSegment) {
      parts.push(Buffer.from([0xff, marker]));
      parts.push(buf.subarray(offset, offset + segLen));
    }

    offset += segLen;
  }

  return Buffer.concat(parts);
}

const PNG_KEEP_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'bKGD']);

function stripPngMetadata(buf: Buffer): Buffer {
  const parts: Buffer[] = [buf.subarray(0, 8)]; // 8-byte PNG signature
  let offset = 8;

  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const chunkTotal = 12 + length;
    if (offset + chunkTotal > buf.length) break;

    if (PNG_KEEP_CHUNKS.has(type)) {
      parts.push(buf.subarray(offset, offset + chunkTotal));
    }
    offset += chunkTotal;
    if (type === 'IEND') break;
  }

  return Buffer.concat(parts);
}

function stripWebpMetadata(buf: Buffer): Buffer {
  // Strip EXIF and XMP RIFF sub-chunks when present, updating RIFF header size
  const chunks: Buffer[] = [];
  let offset = 12;
  let removedAny = false;

  while (offset + 8 <= buf.length) {
    const fourCC = buf.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = buf.readUInt32LE(offset + 4);
    const padded = chunkSize + (chunkSize % 2);
    const total = 8 + padded;
    if (offset + total > buf.length) {
      chunks.push(buf.subarray(offset));
      break;
    }
    if (fourCC === 'EXIF' || fourCC === 'XMP ') {
      removedAny = true;
    } else {
      chunks.push(buf.subarray(offset, offset + total));
    }
    offset += total;
  }

  if (!removedAny) return buf;
  const payload = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + payload.length, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, payload]);
}

/**
 * Pure-binary server-side container duration extractor for MP4 (ISO BMFF mvhd)
 * and WebM (EBML Segment -> Info -> TimestampScale & Duration).
 * Prevents client-side spoofing of video duration without requiring external ffmpeg binaries.
 */
export function extractVideoDurationSeconds(
  buf: Buffer,
  mimeType: 'video/mp4' | 'video/webm',
): number | null {
  try {
    if (mimeType === 'video/mp4') {
      return extractMp4DurationSeconds(buf);
    }
    return extractWebmDurationSeconds(buf);
  } catch {
    return null;
  }
}

function extractMp4DurationSeconds(buf: Buffer): number | null {
  const findBox = (start: number, end: number, target: string): { offset: number; size: number; headerSize: number } | null => {
    let offset = start;
    while (offset + 8 <= end) {
      let size = buf.readUInt32BE(offset);
      const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
      let headerSize = 8;
      if (size === 1) {
        if (offset + 16 > end) break;
        size = Number(buf.readBigUInt64BE(offset + 8));
        headerSize = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < headerSize || offset + size > end) break;
      if (type === target) return { offset, size, headerSize };
      offset += size;
    }
    return null;
  };

  const moov = findBox(0, buf.length, 'moov');
  if (!moov) return null;
  const mvhd = findBox(moov.offset + moov.headerSize, moov.offset + moov.size, 'mvhd');
  if (!mvhd) return null;

  const p = mvhd.offset + mvhd.headerSize;
  if (p + 20 > buf.length) return null;
  const version = buf[p];
  if (version === 0) {
    if (p + 20 > buf.length) return null;
    const timescale = buf.readUInt32BE(p + 12);
    const duration = buf.readUInt32BE(p + 16);
    if (!timescale) return null;
    return duration / timescale;
  }
  if (version === 1) {
    if (p + 32 > buf.length) return null;
    const timescale = buf.readUInt32BE(p + 20);
    const duration = Number(buf.readBigUInt64BE(p + 24));
    if (!timescale) return null;
    return duration / timescale;
  }
  return null;
}

function readEbmlVint(buf: Buffer, offset: number, keepMarker: boolean): { value: number; length: number } | null {
  if (offset >= buf.length) return null;
  const first = buf[offset];
  if (first === 0) return null;
  let mask = 0x80;
  let length = 1;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length++;
  }
  if (length > 8 || offset + length > buf.length) return null;
  let value = keepMarker ? first : first & ~mask;
  for (let i = 1; i < length; i++) {
    value = value * 256 + buf[offset + i];
  }
  return { value, length };
}

function extractWebmDurationSeconds(buf: Buffer): number | null {
  // Scan top-level EBML elements for Segment (0x18538067), then Info (0x1549A966)
  let offset = 0;
  let segmentStart = -1;
  let segmentEnd = buf.length;

  while (offset < buf.length) {
    const id = readEbmlVint(buf, offset, true);
    if (!id) break;
    const size = readEbmlVint(buf, offset + id.length, false);
    if (!size) break;
    const dataStart = offset + id.length + size.length;
    if (id.value === 0x18538067) {
      segmentStart = dataStart;
      // Unknown size VINT (all 1s) means rest of buffer
      const allOnes = Math.pow(2, 7 * size.length) - 1;
      segmentEnd = size.value === allOnes ? buf.length : Math.min(buf.length, dataStart + size.value);
      break;
    }
    offset = dataStart + size.value;
  }
  if (segmentStart === -1) return null;

  let cur = segmentStart;
  while (cur < segmentEnd) {
    const id = readEbmlVint(buf, cur, true);
    if (!id) break;
    const size = readEbmlVint(buf, cur + id.length, false);
    if (!size) break;
    const dataStart = cur + id.length + size.length;
    const dataEnd = Math.min(segmentEnd, dataStart + size.value);
    if (id.value === 0x1549a966) {
      // Info element: parse TimestampScale (0x2AD7B1) & Duration (0x4489)
      let scale = 1_000_000;
      let durationTicks: number | null = null;
      let inner = dataStart;
      while (inner < dataEnd) {
        const subId = readEbmlVint(buf, inner, true);
        if (!subId) break;
        const subSize = readEbmlVint(buf, inner + subId.length, false);
        if (!subSize) break;
        const subStart = inner + subId.length + subSize.length;
        const subLen = subSize.value;
        if (subStart + subLen > dataEnd) break;
        if (subId.value === 0x2ad7b1 && subLen >= 1 && subLen <= 8) {
          let v = 0;
          for (let i = 0; i < subLen; i++) v = v * 256 + buf[subStart + i];
          if (v > 0) scale = v;
        } else if (subId.value === 0x4489) {
          if (subLen === 4) durationTicks = buf.readFloatBE(subStart);
          else if (subLen === 8) durationTicks = buf.readDoubleBE(subStart);
        }
        inner = subStart + subLen;
      }
      if (durationTicks !== null && Number.isFinite(durationTicks)) {
        return (durationTicks * scale) / 1e9;
      }
      return null;
    }
    cur = dataEnd;
  }
  return null;
}

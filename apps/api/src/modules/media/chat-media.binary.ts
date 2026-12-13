import crypto from 'crypto';
import fs from 'fs';
import { detectMediaByMagicBytes, extractVideoDurationSeconds } from './media.binary';

export type ChatMediaType = 'image' | 'video' | 'audio' | 'document';

export const CHAT_ALLOWED_MIMES: Record<
  string,
  { mediaType: ChatMediaType; maxBytes: number; maxDurationSeconds?: number; ext: string }
> = {
  // Images (<= 10 MB)
  'image/jpeg': { mediaType: 'image', maxBytes: 10 * 1024 * 1024, ext: 'jpg' },
  'image/png': { mediaType: 'image', maxBytes: 10 * 1024 * 1024, ext: 'png' },
  'image/webp': { mediaType: 'image', maxBytes: 10 * 1024 * 1024, ext: 'webp' },
  // Videos (<= 50 MB, <= 180s)
  'video/mp4': { mediaType: 'video', maxBytes: 50 * 1024 * 1024, maxDurationSeconds: 180, ext: 'mp4' },
  'video/webm': { mediaType: 'video', maxBytes: 50 * 1024 * 1024, maxDurationSeconds: 180, ext: 'webm' },
  // Audio / Voice Notes (<= 10 MB, <= 300s)
  'audio/webm': { mediaType: 'audio', maxBytes: 10 * 1024 * 1024, maxDurationSeconds: 300, ext: 'webm' },
  'audio/ogg': { mediaType: 'audio', maxBytes: 10 * 1024 * 1024, maxDurationSeconds: 300, ext: 'ogg' },
  'audio/mp4': { mediaType: 'audio', maxBytes: 10 * 1024 * 1024, maxDurationSeconds: 300, ext: 'm4a' },
  'audio/mpeg': { mediaType: 'audio', maxBytes: 10 * 1024 * 1024, maxDurationSeconds: 300, ext: 'mp3' },
  // Documents (CHAT-DEC-06 Option A: <= 25 MB, STRICTLY NO ZIP ARCHIVES!)
  'application/pdf': { mediaType: 'document', maxBytes: 25 * 1024 * 1024, ext: 'pdf' },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    mediaType: 'document',
    maxBytes: 25 * 1024 * 1024,
    ext: 'docx',
  },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
    mediaType: 'document',
    maxBytes: 25 * 1024 * 1024,
    ext: 'xlsx',
  },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': {
    mediaType: 'document',
    maxBytes: 25 * 1024 * 1024,
    ext: 'pptx',
  },
  'text/plain': { mediaType: 'document', maxBytes: 25 * 1024 * 1024, ext: 'txt' },
  'text/csv': { mediaType: 'document', maxBytes: 25 * 1024 * 1024, ext: 'csv' },
};

const MAX_IMAGE_DIMENSION = 10_000;
const MAX_IMAGE_PIXELS = 40_000_000;

export interface VerifiedChatBinary {
  mediaType: ChatMediaType;
  mimeType: string;
  ext: string;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
}

/**
 * Sanitizes an original filename to prevent path traversal, CRLF header injection, and control chars.
 */
export function sanitizeFilename(raw: string): string {
  const base = raw.replace(/[/\\]/g, '_').replace(/[\x00-\x1f\x7f"<>:|?*]/g, '_').trim();
  const safe = base.length > 0 ? base : 'attachment';
  return safe.slice(0, 180);
}

/**
 * Computes SHA-256 checksum streaming from disk (zero full-file RAM buffering!).
 */
export async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Extracts image dimensions from header bytes to defeat decompression / pixel bombs
 * without decoding the whole image into uncompressed RGBA RAM.
 */
export function parseImageDimensions(
  head: Buffer,
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp',
): { width: number; height: number } | null {
  try {
    if (mimeType === 'image/png' && head.length >= 24) {
      return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
    }
    if (mimeType === 'image/jpeg') {
      let off = 2;
      while (off + 9 < head.length) {
        if (head[off] !== 0xff) break;
        const marker = head[off + 1];
        if (
          marker === 0xc0 ||
          marker === 0xc1 ||
          marker === 0xc2 ||
          marker === 0xc3
        ) {
          const height = head.readUInt16BE(off + 5);
          const width = head.readUInt16BE(off + 7);
          return { width, height };
        }
        if (marker === 0xd9 || marker === 0xda) break;
        const len = head.readUInt16BE(off + 2);
        if (len < 2) break;
        off += 2 + len;
      }
    }
    if (mimeType === 'image/webp' && head.length >= 30) {
      const chunk = head.subarray(12, 16).toString('ascii');
      if (chunk === 'VP8X' && head.length >= 30) {
        const w = 1 + (head[24] | (head[25] << 8) | (head[26] << 16));
        const h = 1 + (head[27] | (head[28] << 8) | (head[29] << 16));
        return { width: w, height: h };
      }
      if (chunk === 'VP8 ' && head.length >= 30) {
        const w = head.readUInt16LE(26) & 0x3fff;
        const h = head.readUInt16LE(28) & 0x3fff;
        return { width: w, height: h };
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Checks if a buffer contains dangerous active/executable/HTML/SVG/polyglot signatures.
 */
function hasDangerousTextOrPolyglotPrefix(buf: Buffer): boolean {
  // Reject NUL bytes (binary disguised as text)
  if (buf.includes(0x00)) return true;
  // Reject ELF, PE/EXE, Mach-O, ZIP, PDF, Shebang
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return true; // MZ (EXE/DLL)
  if (buf.length >= 4 && buf[0] === 0x7f && buf.subarray(1, 4).toString('ascii') === 'ELF') return true;
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return true; // PK ZIP
  if (buf.subarray(0, 5).toString('ascii') === '%PDF-') return true;
  const sample = buf.subarray(0, 1024).toString('utf8').trimStart().toLowerCase();
  if (
    sample.startsWith('<!doctype') ||
    sample.startsWith('<html') ||
    sample.startsWith('<svg') ||
    sample.startsWith('<?xml') ||
    sample.startsWith('<?php') ||
    sample.startsWith('#!') ||
    sample.includes('<script') ||
    sample.includes('<iframe') ||
    sample.includes('javascript:')
  ) {
    return true;
  }
  return false;
}

/**
 * Zero-trust server-side magic-byte & container validator for chat media/voice/documents.
 * Strictly enforces CHAT-DEC-06 Option A (NO ZIP archives, NO SVG/HTML/EXE, NO pixel bombs, NO MIME spoofing!).
 */
export async function inspectChatMediaFile(
  filePath: string,
  declaredMimeType: string,
  declaredDurationSeconds?: number | null,
): Promise<{ ok: true; info: VerifiedChatBinary } | { ok: false; reason: string }> {
  const rule = CHAT_ALLOWED_MIMES[declaredMimeType];
  if (!rule) {
    return { ok: false, reason: `MIME type "${declaredMimeType}" is not permitted under CHAT-DEC-06.` };
  }

  const stat = await fs.promises.stat(filePath);
  if (stat.size <= 0 || stat.size > rule.maxBytes) {
    return { ok: false, reason: `File size ${stat.size} exceeds allowed bounds for ${declaredMimeType}.` };
  }

  // Read bounded header + tail sample (<= 64 KB each) for container & magic validation without loading 50 MB into RAM
  const sampleSize = Math.min(stat.size, 65_536);
  const head = Buffer.alloc(sampleSize);
  let tail = head;
  const fh = await fs.promises.open(filePath, 'r');
  try {
    await fh.read(head, 0, sampleSize, 0);
    if (stat.size > 65_536) {
      const tailSize = Math.min(stat.size, 65_536);
      tail = Buffer.alloc(tailSize);
      await fh.read(tail, 0, tailSize, stat.size - tailSize);
    }
  } finally {
    await fh.close();
  }

  // Explicitly block EXE / ELF / HTML / SVG anywhere at header start
  if (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) {
    return { ok: false, reason: 'Executable binary (PE/MZ) is forbidden.' };
  }
  if (head.length >= 4 && head[0] === 0x7f && head.subarray(1, 4).toString('ascii') === 'ELF') {
    return { ok: false, reason: 'Executable binary (ELF) is forbidden.' };
  }
  const headLower = head.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  if (headLower.startsWith('<svg') || headLower.startsWith('<!doctype html') || headLower.startsWith('<html') || headLower.includes('<script')) {
    return { ok: false, reason: 'Active HTML/SVG/Script payload is forbidden.' };
  }

  // 1. Images
  if (rule.mediaType === 'image') {
    const detected = detectMediaByMagicBytes(head);
    if (!detected || detected.mediaType !== 'image') {
      return { ok: false, reason: 'Image magic bytes do not match an allowed image format (JPEG, PNG, WebP).' };
    }
    const actualMime = detected.mimeType as 'image/jpeg' | 'image/png' | 'image/webp';
    const actualRule = CHAT_ALLOWED_MIMES[actualMime] ?? rule;
    const dims = parseImageDimensions(head, actualMime);
    if (dims) {
      if (
        dims.width <= 0 ||
        dims.height <= 0 ||
        dims.width > MAX_IMAGE_DIMENSION ||
        dims.height > MAX_IMAGE_DIMENSION ||
        dims.width * dims.height > MAX_IMAGE_PIXELS
      ) {
        return {
          ok: false,
          reason: `Image dimensions ${dims.width}x${dims.height} exceed decompression safety ceiling.`,
        };
      }
    }
    return {
      ok: true,
      info: {
        mediaType: 'image',
        mimeType: actualMime,
        ext: actualRule.ext,
        width: dims?.width ?? null,
        height: dims?.height ?? null,
        durationSeconds: null,
      },
    };
  }

  // 2. Videos
  if (rule.mediaType === 'video') {
    const detected = detectMediaByMagicBytes(head);
    if (!detected || detected.mediaType !== 'video') {
      return { ok: false, reason: 'Video magic bytes do not match an allowed video format (MP4, WebM).' };
    }
    const actualMime = detected.mimeType as 'video/mp4' | 'video/webm';
    const actualRule = CHAT_ALLOWED_MIMES[actualMime] ?? rule;
    const parsedDur = extractVideoDurationSeconds(head, actualMime);
    const finalDur =
      parsedDur !== null
        ? Math.max(1, Math.ceil(parsedDur), declaredDurationSeconds ?? 0)
        : (declaredDurationSeconds ?? null);
    if (finalDur !== null && finalDur > 180) {
      return { ok: false, reason: 'Video duration exceeds 180 seconds limit.' };
    }
    return {
      ok: true,
      info: {
        mediaType: 'video',
        mimeType: actualMime,
        ext: actualRule.ext,
        width: null,
        height: null,
        durationSeconds: finalDur,
      },
    };
  }

  // 3. Audio / Voice Notes (<= 10 MB, <= 300s)
  if (rule.mediaType === 'audio') {
    const isWebm = head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    const isOgg = head.length >= 4 && head.subarray(0, 4).toString('ascii') === 'OggS';
    const isMp4 = head.length >= 8 && head.subarray(4, 8).toString('ascii') === 'ftyp';
    const isMp3 =
      (head.length >= 3 && head.subarray(0, 3).toString('ascii') === 'ID3') ||
      (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0);

    const matched =
      (declaredMimeType === 'audio/webm' && isWebm) ||
      (declaredMimeType === 'audio/ogg' && isOgg) ||
      (declaredMimeType === 'audio/mp4' && isMp4) ||
      (declaredMimeType === 'audio/mpeg' && isMp3);
    if (!matched) {
      return { ok: false, reason: `Audio magic bytes do not match declared ${declaredMimeType}.` };
    }
    if (declaredDurationSeconds !== undefined && declaredDurationSeconds !== null && declaredDurationSeconds > 300) {
      return { ok: false, reason: 'Voice/audio duration exceeds 300 seconds (5 minutes) limit.' };
    }
    return {
      ok: true,
      info: {
        mediaType: 'audio',
        mimeType: declaredMimeType,
        ext: rule.ext,
        width: null,
        height: null,
        durationSeconds: declaredDurationSeconds ?? null,
      },
    };
  }

  // 4. Documents (CHAT-DEC-06 Option A: PDF, OOXML DOCX/XLSX/PPTX ONLY, TXT, CSV — ZERO arbitrary ZIP!)
  if (declaredMimeType === 'application/pdf') {
    if (head.length < 5 || head.subarray(0, 5).toString('ascii') !== '%PDF-') {
      return { ok: false, reason: 'PDF header (%PDF-) missing.' };
    }
    return {
      ok: true,
      info: { mediaType: 'document', mimeType: declaredMimeType, ext: 'pdf', width: null, height: null, durationSeconds: null },
    };
  }

  if (
    declaredMimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    declaredMimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    declaredMimeType === 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ) {
    // Must start with PK\x03\x04 AND prove OOXML structure ([Content_Types].xml + format directory), NOT a generic ZIP!
    if (head.length < 30 || head[0] !== 0x50 || head[1] !== 0x4b || head[2] !== 0x03 || head[3] !== 0x04) {
      return { ok: false, reason: 'OOXML container signature missing.' };
    }
    const asciiSample = head.toString('latin1') + (tail !== head ? tail.toString('latin1') : '');
    const requiredFolder =
      declaredMimeType.includes('wordprocessingml')
        ? 'word/'
        : declaredMimeType.includes('spreadsheetml')
          ? 'xl/'
          : 'ppt/';
    if (!asciiSample.includes('[Content_Types].xml') || !asciiSample.includes(requiredFolder)) {
      return {
        ok: false,
        reason: 'Generic ZIP archives are rejected (CHAT-DEC-06 Option A); valid OOXML markers required.',
      };
    }
    return {
      ok: true,
      info: {
        mediaType: 'document',
        mimeType: declaredMimeType,
        ext: rule.ext,
        width: null,
        height: null,
        durationSeconds: null,
      },
    };
  }

  if (declaredMimeType === 'text/plain' || declaredMimeType === 'text/csv') {
    if (hasDangerousTextOrPolyglotPrefix(head)) {
      return { ok: false, reason: 'Disallowed binary, HTML, SVG, script, or polyglot payload in text/csv file.' };
    }
    return {
      ok: true,
      info: {
        mediaType: 'document',
        mimeType: declaredMimeType,
        ext: rule.ext,
        width: null,
        height: null,
        durationSeconds: null,
      },
    };
  }

  return { ok: false, reason: 'Unsupported chat document format.' };
}

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { z } from 'zod';
import { Errors } from '../../kernel/errors';
import { AuthContext, YamnaRequest } from '../../kernel/request-context';
import { parseIdParam } from '../../kernel/validation';
import { AuthGuard } from '../authorization/auth.guard';
import { ChatMediaUploadService, MAX_UPLOAD_CHUNK_BYTES } from './chat-media-upload.service';
import { sanitizeFilename } from './chat-media.binary';
import { AuthorizedMediaStreamResource, MediaService } from './media.service';

const initUploadSchema = z.object({
  scope: z.enum(['chat', 'general']).optional().default('chat'),
  mimeType: z.string().trim().min(3).max(128),
  originalFilename: z.string().trim().min(1).max(255),
  fileSizeBytes: z.coerce.number().int().positive().max(52_428_800),
  chunkSizeBytes: z.coerce.number().int().min(65_536).max(MAX_UPLOAD_CHUNK_BYTES).optional(),
  durationSeconds: z.coerce.number().int().positive().max(300).optional(),
});

const uuidSchema = z.string().uuid();

interface UploadedFilePayload {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

export type ParsedByteRange =
  | { status: 'full' }
  | { status: 'partial'; start: number; end: number }
  | { status: 'unsatisfiable' };

/**
 * RFC 9110 compliant single byte-range parser supporting:
 *  - `bytes=start-end`
 *  - `bytes=start-` (open-ended to EOF)
 *  - `bytes=-suffixLength` (last N bytes)
 * Rejects malformed syntax, multi-range lists, inverted bounds, or out-of-range offsets with `unsatisfiable` (HTTP 416).
 */
export function parseByteRangeHeader(rangeHeader: string | undefined, totalLength: number): ParsedByteRange {
  if (!rangeHeader || !rangeHeader.trim()) {
    return { status: 'full' };
  }

  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) {
    return { status: 'unsatisfiable' };
  }

  const [, startStr, endStr] = match;
  if ((!startStr && !endStr) || totalLength <= 0) {
    return { status: 'unsatisfiable' };
  }

  // Suffix range: bytes=-N -> last N bytes
  if (!startStr && endStr) {
    const suffixLength = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return { status: 'unsatisfiable' };
    }
    const clampedLen = Math.min(suffixLength, totalLength);
    return {
      status: 'partial',
      start: totalLength - clampedLen,
      end: totalLength - 1,
    };
  }

  const start = Number.parseInt(startStr, 10);
  if (!Number.isFinite(start) || start < 0 || start >= totalLength) {
    return { status: 'unsatisfiable' };
  }

  let end = endStr ? Number.parseInt(endStr, 10) : totalLength - 1;
  if (!Number.isFinite(end)) {
    return { status: 'unsatisfiable' };
  }
  if (end >= totalLength) {
    end = totalLength - 1;
  }
  if (start > end) {
    return { status: 'unsatisfiable' };
  }

  return { status: 'partial', start, end };
}

@Controller('media')
export class MediaController {
  constructor(
    @Inject(MediaService) private readonly media: MediaService,
    @Inject(ChatMediaUploadService) private readonly chatUploads: ChatMediaUploadService,
  ) {}

  // ===========================================================================
  // Phase 2F: Resumable Disk-Backed Chunked Uploads (Static paths BEFORE :mediaId!)
  // ===========================================================================

  @Post('uploads/init')
  @UseGuards(AuthGuard)
  async initResumableUpload(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = initUploadSchema.parse(body);
    return this.chatUploads.initUpload(req.auth!, parsed);
  }

  @Put('uploads/:sessionId/chunk')
  @UseGuards(AuthGuard)
  async uploadChunk(
    @Req() req: YamnaRequest,
    @Param('sessionId') sessionIdRaw: string,
  ) {
    const sessionId = uuidSchema.parse(sessionIdRaw);
    const chunkBuf = await this.readBoundedChunkFromRequest(req, MAX_UPLOAD_CHUNK_BYTES);
    return this.chatUploads.uploadChunk(req.auth!, sessionId, req.header('content-range'), chunkBuf);
  }

  @Post('uploads/:sessionId/complete')
  @UseGuards(AuthGuard)
  async completeResumableUpload(
    @Req() req: YamnaRequest,
    @Param('sessionId') sessionIdRaw: string,
  ) {
    const sessionId = uuidSchema.parse(sessionIdRaw);
    return this.chatUploads.completeUpload(req.auth!, sessionId);
  }

  @Delete('uploads/:sessionId')
  @UseGuards(AuthGuard)
  async abortResumableUpload(
    @Req() req: YamnaRequest,
    @Param('sessionId') sessionIdRaw: string,
  ) {
    const sessionId = uuidSchema.parse(sessionIdRaw);
    return this.chatUploads.abortUpload(req.auth!, sessionId);
  }

  private async readBoundedChunkFromRequest(req: YamnaRequest, maxBytes: number): Promise<Buffer> {
    if (Buffer.isBuffer(req.body)) {
      if (req.body.length > maxBytes) {
        throw Errors.validation([{ path: 'chunk', message: `Chunk exceeds ${maxBytes} bytes limit.` }]);
      }
      return req.body;
    }
    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (d: Buffer | string) => {
        const b = Buffer.isBuffer(d) ? d : Buffer.from(d);
        total += b.length;
        if (total > maxBytes) {
          reject(Errors.validation([{ path: 'chunk', message: `Chunk exceeds ${maxBytes} bytes limit.` }]));
          return;
        }
        chunks.push(b);
      });
      req.on('error', reject);
      req.on('end', () => resolve(Buffer.concat(chunks, total)));
    });
  }

  @Post('upload')
  @UseGuards(AuthGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 52_428_800 }, // 50 MB hard ceiling (NFR-07); default storage is memoryStorage
    }),
  )
  async upload(@Req() req: YamnaRequest, @UploadedFile() file: UploadedFilePayload | undefined) {
    if (!file || !file.buffer) {
      throw Errors.validation([{ path: 'file', message: 'Multipart field "file" is required.' }]);
    }

    const durationRaw =
      (req.body && typeof req.body === 'object' && 'durationSeconds' in req.body
        ? (req.body as { durationSeconds?: string }).durationSeconds
        : undefined) ?? req.header('x-media-duration-seconds');

    let durationSeconds: number | undefined;
    if (durationRaw !== undefined && String(durationRaw).trim() !== '') {
      const num = Number(durationRaw);
      if (!Number.isFinite(num)) {
        throw Errors.validation([{ path: 'durationSeconds', message: 'durationSeconds must be a valid integer.' }]);
      }
      durationSeconds = Math.trunc(num);
    }

    return this.media.upload(req.auth!, file.buffer, durationSeconds);
  }

  @Post(':mediaId/stream-ticket')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  async createStreamTicket(@Req() req: YamnaRequest, @Param('mediaId') mediaIdRaw: string) {
    const mediaId = parseIdParam(mediaIdRaw, 'mediaId');
    return this.media.issueStreamTicket(req.auth!, mediaId);
  }

  @Get(':mediaId/stream')
  async stream(
    @Req() req: YamnaRequest,
    @Param('mediaId') mediaIdRaw: string,
    @Query('ticket') ticket: string | undefined,
    @Res() res: Response,
  ) {
    const mediaId = parseIdParam(mediaIdRaw, 'mediaId');
    const auth = await this.media.authenticateStreamRequest(mediaId, ticket, req.header('authorization'));
    return this.streamAuthorizedMedia(auth, mediaId, req, res);
  }

  @Get(':mediaId/thumbnail')
  @UseGuards(AuthGuard)
  async thumbnail(@Req() req: YamnaRequest, @Param('mediaId') mediaIdRaw: string, @Res() res: Response) {
    const mediaId = parseIdParam(mediaIdRaw, 'mediaId');
    const resource = await this.media.getAuthorizedThumbnailResource(req.auth!, mediaId);
    return this.pipeAuthorizedResource(resource, req, res);
  }

  @Get(':mediaId')
  @UseGuards(AuthGuard)
  async download(@Req() req: YamnaRequest, @Param('mediaId') mediaIdRaw: string, @Res() res: Response) {
    const mediaId = parseIdParam(mediaIdRaw, 'mediaId');
    return this.streamAuthorizedMedia(req.auth!, mediaId, req, res);
  }

  private async streamAuthorizedMedia(
    auth: AuthContext,
    mediaId: string,
    req: YamnaRequest,
    res: Response,
  ): Promise<void> {
    const resource = await this.media.getAuthorizedStreamResource(auth, mediaId);
    return this.pipeAuthorizedResource(resource, req, res);
  }

  private async pipeAuthorizedResource(
    resource: AuthorizedMediaStreamResource,
    req: YamnaRequest,
    res: Response,
  ): Promise<void> {
    const { mimeType, totalLength, openStream, mediaType, originalFilename } = resource;
    const rangeHeader = req.headers.range;
    const parsed = parseByteRangeHeader(rangeHeader, totalLength);

    res.setHeader('Content-Type', mimeType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // Explicit CORP override so split-origin <video src> (e.g. :3000 -> :4000) streams cleanly under Helmet
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (mediaType === 'document') {
      const safeName = sanitizeFilename(originalFilename ?? `document_${resource.mediaId}`);
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('Content-Security-Policy', 'sandbox');
    }

    if (parsed.status === 'unsatisfiable') {
      res.status(416);
      res.setHeader('Content-Range', `bytes */${totalLength}`);
      res.end();
      return;
    }

    const isPartial = parsed.status === 'partial';
    const byteLength = isPartial ? parsed.end - parsed.start + 1 : totalLength;

    if (isPartial) {
      res.status(206);
      res.setHeader('Content-Range', `bytes ${parsed.start}-${parsed.end}/${totalLength}`);
    } else {
      res.status(200);
    }
    res.setHeader('Content-Length', String(byteLength));

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = openStream(isPartial ? { start: parsed.start, end: parsed.end } : undefined);

    await new Promise<void>((resolve) => {
      const cleanup = () => {
        if (!stream.destroyed) {
          stream.destroy();
        }
      };

      res.once('close', () => {
        cleanup();
        resolve();
      });

      res.once('finish', () => {
        resolve();
      });

      stream.once('error', () => {
        cleanup();
        if (!res.headersSent) {
          res.status(404).end();
        } else if (!res.writableEnded) {
          res.end();
        }
        resolve();
      });

      stream.pipe(res);
    });
  }
}

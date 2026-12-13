import { Inject, Injectable } from '@nestjs/common';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AppConfig } from '../../kernel/config';
import { APP_CONFIG } from '../../kernel/crypto.service';

export interface StorageObjectStats {
  size: number;
}

export interface ByteRangeOptions {
  start: number;
  end: number;
}

export interface StorageAdapter {
  putObject(storageKey: string, data: Buffer): Promise<void>;
  getObject(storageKey: string): Promise<Buffer | null>;
  statObject(storageKey: string): Promise<StorageObjectStats | null>;
  createReadStream(storageKey: string, range?: ByteRangeOptions): fs.ReadStream;
  deleteObject(storageKey: string): Promise<void>;
}

/**
 * LocalDiskStorageAdapter behind StorageAdapter boundary.
 * In production, swap seamlessly with an S3/R2/MinIO adapter without altering MediaService.
 */
@Injectable()
export class LocalDiskStorageAdapter implements StorageAdapter {
  private readonly rootDir: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.rootDir =
      config.nodeEnv === 'test'
        ? path.join(os.tmpdir(), `yamna-test-media-${process.pid}`)
        : path.resolve(process.cwd(), './.data/media');
    fs.mkdirSync(this.rootDir, { recursive: true });
  }

  private resolveSafePath(storageKey: string): string {
    const safeKey = storageKey.replace(/[^a-zA-Z0-9._/-]/g, '_');
    const resolved = path.resolve(this.rootDir, safeKey);
    if (!resolved.startsWith(this.rootDir)) {
      throw new Error('Invalid storage key path traversal attempt');
    }
    return resolved;
  }

  async putObject(storageKey: string, data: Buffer): Promise<void> {
    const filePath = this.resolveSafePath(storageKey);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(filePath, data);
  }

  async getObject(storageKey: string): Promise<Buffer | null> {
    const filePath = this.resolveSafePath(storageKey);
    try {
      return await fs.promises.readFile(filePath);
    } catch {
      return null;
    }
  }

  async statObject(storageKey: string): Promise<StorageObjectStats | null> {
    const filePath = this.resolveSafePath(storageKey);
    try {
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile()) return null;
      return { size: stat.size };
    } catch {
      return null;
    }
  }

  createReadStream(storageKey: string, range?: ByteRangeOptions): fs.ReadStream {
    const filePath = this.resolveSafePath(storageKey);
    return range
      ? fs.createReadStream(filePath, { start: range.start, end: range.end })
      : fs.createReadStream(filePath);
  }

  async deleteObject(storageKey: string): Promise<void> {
    const filePath = this.resolveSafePath(storageKey);
    try {
      await fs.promises.unlink(filePath);
    } catch {
      // Ignore already-absent object
    }
  }

  /**
   * Resolves a verified local path for streaming upload/scanning (strictly confined inside rootDir).
   */
  resolvePath(storageKey: string): string {
    return this.resolveSafePath(storageKey);
  }

  /**
   * Initializes an empty temporary file on disk for chunked resumable uploads (zero RAM buffering).
   */
  async initTempObject(tempStorageKey: string): Promise<void> {
    const filePath = this.resolveSafePath(tempStorageKey);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(filePath, Buffer.alloc(0));
  }

  /**
   * Writes a single bounded chunk directly to disk at exact byte offset without holding the whole file in RAM.
   */
  async writeChunkAtOffset(tempStorageKey: string, offset: number, chunk: Buffer): Promise<void> {
    const filePath = this.resolveSafePath(tempStorageKey);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const handle = await fs.promises.open(filePath, fs.existsSync(filePath) ? 'r+' : 'w+');
    try {
      await handle.write(chunk, 0, chunk.length, offset);
    } finally {
      await handle.close();
    }
  }

  /**
   * Atomically promotes a finalized temp upload file into its canonical object storage key.
   */
  async promoteFile(sourceKey: string, destinationKey: string): Promise<void> {
    const src = this.resolveSafePath(sourceKey);
    const dst = this.resolveSafePath(destinationKey);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    try {
      await fs.promises.rename(src, dst);
    } catch {
      await fs.promises.copyFile(src, dst);
      await fs.promises.unlink(src).catch(() => undefined);
    }
  }
}

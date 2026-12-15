import { Inject, Injectable, Logger, BadRequestException, InternalServerErrorException } from '@nestjs/common';
import type { DbClient } from '../../../common/db/postgrest-client';
import { DatabaseService } from '../../../common/database/database.service';
import { OBJECT_STORE, type ObjectStore } from '../../../common/storage/object-store';
import * as crypto from 'crypto';
import { gzip } from 'zlib';
import { promisify } from 'util';
import { MAX_CAD_FILE_BYTES } from '../../../common/upload-limits';
import { NC_PROGRAM_EXTENSIONS } from '../costing/cam/nc-machine';

const gzipAsync = promisify(gzip);

// File upload type definition
interface UploadedFile {
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/**
 * Production-Grade File Storage Service
 *
 * Responsibilities:
 * - Validate files (type, size, content)
 * - Upload files to the object store (an S3-compatible bucket)
 * - Generate secure signed URLs
 * - Track file metadata in database
 * - Handle file versioning
 * - Ensure data integrity
 */
/** The kinds of file a BOM item stores: its 3D model, its 2D drawing, its DXF/DWG drawing, and its board set (one zip). */
/** `blank`: the model of the blank a part is machined from (a forging or casting), kept beside the part's own model. */
/** `nc`: an NC program of the part (G-code text), timed by the CAD engine. */
export type StoredFileType = '3d' | '2d' | 'dxf' | 'board' | 'blank' | 'nc';

/**
 * The name a stored file was sent under, as its storage path keeps it: the last segment without the time the store puts in front
 * of it (generateStoragePath: "<time in ms>_<name>", the name in lower case with every character but letters, digits, '.', '_' and
 * '-' written as '_'). A path this service did not make is answered with its last segment.
 */
export function sentFileName(storagePath: string): string {
  return storagePath.slice(storagePath.lastIndexOf('/') + 1).replace(/^\d{13}_/, '');
}

@Injectable()
export class FileStorageService {
  private readonly logger = new Logger(FileStorageService.name);
  private database: DbClient;
  private readonly BUCKET_NAME = 'bom-files';
  private readonly MAX_FILE_SIZE = MAX_CAD_FILE_BYTES;

  // Industry standard: Define allowed file types explicitly
  private readonly ALLOWED_3D_TYPES = [
    'application/step',
    'application/sla',
    'model/stl',
    'application/octet-stream', // For STEP files without proper MIME type
  ];

  private readonly ALLOWED_2D_TYPES = [
    'application/pdf',
    'image/png',
    'image/jpeg',
    'image/jpg',
  ];

  private readonly ALLOWED_3D_EXTENSIONS = ['.stp', '.step', '.stl', '.obj', '.iges', '.igs'];
  // A blank is compared with the part solid against solid: only a STEP file carries that.
  private readonly ALLOWED_BLANK_EXTENSIONS = ['.stp', '.step'];
  private readonly ALLOWED_2D_EXTENSIONS = ['.pdf', '.dwg', '.dxf', '.png', '.jpg', '.jpeg'];

  constructor(
    private readonly databaseService: DatabaseService,
    @Inject(OBJECT_STORE) private readonly store: ObjectStore,
  ) {
    // Only the file-reference check (an RPC) needs the database; the bytes go through the ObjectStore.
    this.database = this.databaseService.getPrivilegedClient('storage: which stored files are still referenced');
  }

  /**
   * Validate file before upload
   * - Check file size
   * - Verify file type against whitelist
   * - Validate file extension
   */
  private readonly ALLOWED_DXF_EXTENSIONS = ['.dxf', '.dwg'];
  /** A board set is always stored as one zip (loose Gerber files are packed into it before upload: costing/pcb/board-graph/board-files.ts). */
  private readonly ALLOWED_BOARD_EXTENSIONS = ['.zip'];

  private validateFile(
    file: UploadedFile,
    fileType: StoredFileType,
  ): void {
    // Check file size
    if (file.size > this.MAX_FILE_SIZE) {
      throw new BadRequestException(
        `File size exceeds maximum allowed size of ${this.MAX_FILE_SIZE / 1024 / 1024}MB`,
      );
    }

    // Check file extension
    const extension = '.' + file.originalname.split('.').pop()?.toLowerCase();
    const allowedExtensions = fileType === '3d'
      ? this.ALLOWED_3D_EXTENSIONS
      : fileType === 'blank'
        ? this.ALLOWED_BLANK_EXTENSIONS
      : fileType === 'nc'
        ? NC_PROGRAM_EXTENSIONS
      : fileType === 'dxf'
        ? this.ALLOWED_DXF_EXTENSIONS
        : fileType === 'board'
          ? this.ALLOWED_BOARD_EXTENSIONS
          : this.ALLOWED_2D_EXTENSIONS;

    if (!allowedExtensions.includes(extension)) {
      throw new BadRequestException(
        `Invalid file extension. Allowed extensions for ${fileType} files: ${allowedExtensions.join(', ')}`,
      );
    }

    // DXF/DWG have no standard MIME type — skip MIME check for these formats. A board set's zip was checked by the archive gate.
    if (fileType === 'dxf' || fileType === 'board' || fileType === 'nc') return; // an NC program's MIME type is anyone's guess

    const allowedMimeTypes = fileType === '3d' || fileType === 'blank'
      ? this.ALLOWED_3D_TYPES
      : this.ALLOWED_2D_TYPES;

    const isNonStandardMime = ['.dxf', '.dwg'].includes(extension);
    if (file.mimetype && !allowedMimeTypes.includes(file.mimetype) && !isNonStandardMime) {
      if (fileType === '2d') {
        throw new BadRequestException(
          `Invalid file type. Allowed types: ${allowedMimeTypes.join(', ')}`,
        );
      }
    }
  }

  /**
   * The Content-Type the object is stored with. The client's claim is kept only when it is one this kind of file is allowed to have
   * (so a PDF still opens as a PDF); anything else, such as text/html on a model or NC upload, is stored as plain bytes.
   */
  private storedContentType(claimed: string | undefined, fileType: StoredFileType): string {
    const allowed = fileType === '2d' ? this.ALLOWED_2D_TYPES : fileType === '3d' || fileType === 'blank' ? this.ALLOWED_3D_TYPES : [];
    return claimed && allowed.includes(claimed) ? claimed : 'application/octet-stream';
  }

  /**
   * Calculate SHA-256 checksum for file integrity
   */
  private calculateChecksum(buffer: Buffer): string {
    return crypto.createHash('sha256').update(buffer).digest('hex');
  }

  /**
   * Generate storage path following industry-standard structure
   * Pattern: {userId}/{projectId}/bom-items/{bomItemId}/{fileType}/{timestamp}_{filename}
   */
  private generateStoragePath(
    userId: string,
    projectId: string,
    bomItemId: string,
    fileType: StoredFileType,
    originalName: string,
  ): string {
    const timestamp = Date.now();
    const sanitizedFilename = originalName
      .replace(/[^a-zA-Z0-9._-]/g, '_') // Sanitize filename
      .toLowerCase();

    return `${userId}/${projectId}/bom-items/${bomItemId}/${fileType}/${timestamp}_${sanitizedFilename}`;
  }

  /**
   * Upload file to the object store
   * Returns storage path and file metadata
   */
  async uploadFile(
    file: UploadedFile,
    fileType: StoredFileType,
    userId: string,
    projectId: string,
    bomItemId: string,
  ): Promise<{
    storagePath: string;
    fileName: string;
    fileSize: number;
    mimeType: string;
    checksum: string;
  }> {
    // Validate file
    this.validateFile(file, fileType);

    // Calculate checksum for integrity
    const checksum = this.calculateChecksum(file.buffer);

    // Compress DXF/DWG files with gzip — they're text-based and compress ~90%,
    const ext = '.' + (file.originalname.split('.').pop()?.toLowerCase() ?? '');
    const shouldCompress = ['.dxf', '.dwg'].includes(ext);
    const uploadBuffer = shouldCompress
      ? await gzipAsync(file.buffer, { level: 6 })
      : file.buffer;

    // Generate storage path (append .gz so we know to decompress on download)
    const storagePath = this.generateStoragePath(
      userId,
      projectId,
      bomItemId,
      fileType,
      file.originalname,
    ) + (shouldCompress ? '.gz' : '');

    try {
      await this.store.put(this.BUCKET_NAME, storagePath, uploadBuffer, {
        contentType: shouldCompress ? 'application/octet-stream' : this.storedContentType(file.mimetype, fileType),
        upsert: false,
      });

      return {
        storagePath,
        fileName: file.originalname,
        fileSize: file.size,
        mimeType: file.mimetype,
        checksum,
      };
    } catch (error) {
      throw new InternalServerErrorException(
        `File upload failed: ${error.message}`,
      );
    }
  }

  /**
   * Stores what the application made from a stored file (the mesh of a model, its poster) at a path derived from that file's own
   * (modules/model-previews). Written over by a retry: the same file gives the same path and the same bytes, so nothing is left behind.
   */
  async putDerived(storagePath: string, bytes: Buffer, contentType: string): Promise<void> {
    await this.store.put(this.BUCKET_NAME, storagePath, bytes, { contentType, upsert: true });
  }

  /**
   * Generate signed URL for secure file download
   * - URLs expire after specified duration (default: 1 hour)
   * - Enforces access control through RLS policies
   */
  async getSignedUrl(
    storagePath: string,
    expiresIn: number = 3600, // 1 hour in seconds
  ): Promise<string> {
    try {
      return await this.store.signedGetUrl(this.BUCKET_NAME, storagePath, expiresIn);
    } catch (error) {
      this.logger.error(`Could not sign a download URL for ${storagePath}: ${error instanceof Error ? error.message : error}`);
      throw new InternalServerErrorException('Failed to generate a download URL');
    }
  }

  /**
   * The bytes of a stored file, or null when nothing is stored at the path (a row can name a file this environment never received:
   * an item carried over from another database). Any other failure throws. Read straight from the store: no signed URL round trip.
   */
  async download(storagePath: string): Promise<Buffer | null> {
    return this.store.get(this.BUCKET_NAME, storagePath);
  }

  /** The names directly under a folder of the bucket. A listing that fails is an empty list (callers fall back). */
  async listFiles(directoryPath: string): Promise<string[]> {
    try {
      return await this.store.list(this.BUCKET_NAME, directoryPath);
    } catch (error) {
      this.logger.warn(`Could not list ${directoryPath}: ${error instanceof Error ? error.message : error}`);
      return [];
    }
  }

  /**
   * Deletes the files nothing references any more, and returns how many it removed. Parts of an assembly can share one stored
   * object, so a path is only deleted when no item (and no upload that still needs its original) points at it. If the
   * reference check cannot be answered, nothing is deleted: not knowing is never a reason to remove someone's file.
   */
  async removeUnreferencedFiles(storagePaths: string[]): Promise<number> {
    const paths = [...new Set(storagePaths)];
    if (paths.length === 0) return 0;
    const { data, error } = await this.database.rpc('file_paths_in_use', { p_paths: paths });
    if (error) throw new InternalServerErrorException(`Could not check which files are still in use: ${error.message}`);
    const inUse = new Set((data ?? []) as string[]);
    const unreferenced = paths.filter((p) => !inUse.has(p));
    try {
      await this.store.remove(this.BUCKET_NAME, unreferenced);
    } catch (error) {
      throw new InternalServerErrorException(`Failed to delete files: ${error instanceof Error ? error.message : error}`);
    }
    return unreferenced.length;
  }

  /** Deletes one stored file (missing is fine). */
  async deleteFile(storagePath: string): Promise<void> {
    try {
      await this.store.remove(this.BUCKET_NAME, [storagePath]);
    } catch (error) {
      throw new InternalServerErrorException(`File deletion failed: ${error instanceof Error ? error.message : error}`);
    }
  }
}

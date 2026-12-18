import { Readable } from "node:stream";

import { Storage, type FileMetadata } from "@google-cloud/storage";

import { readEnv, type EnvSource } from "../../utils/env.ts";
import { requireConfigValue } from "../service-config.ts";
import {
  normalizeStorageKey,
  StorageObjectNotFoundError,
  type StorageService,
} from "./types.ts";

type CreateGcsStorageServiceOptions = {
  client?: Storage;
  env?: EnvSource;
};

function hasStatus(error: unknown, status: number): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    error.code === status
  );
}

function objectMetadata(metadata: FileMetadata) {
  const size = Number(metadata.size);
  return {
    contentLength: Number.isSafeInteger(size) && size >= 0 ? size : undefined,
    contentType: metadata.contentType,
    etag: metadata.etag,
  };
}

// The runtime identity uses Application Default Credentials. This backend
// reads and writes through the app without public URLs or object ACLs.
export function createGcsStorageService({
  client,
  env = process.env,
}: CreateGcsStorageServiceOptions = {}): StorageService {
  const bucketName = requireConfigValue(
    "storage",
    "GCS_BUCKET",
    readEnv(env, "GCS_BUCKET"),
  );
  const bucket = (client ?? new Storage()).bucket(bucketName);

  async function readMetadata(key: string) {
    try {
      const [metadata] = await bucket.file(key).getMetadata();
      return metadata;
    } catch (error) {
      if (hasStatus(error, 404)) {
        throw new StorageObjectNotFoundError(key);
      }
      throw error;
    }
  }

  return {
    async deleteObject(key) {
      await bucket
        .file(normalizeStorageKey(key))
        .delete({ ignoreNotFound: true });
    },
    async getObject(key) {
      const normalizedKey = normalizeStorageKey(key);
      const metadata = await readMetadata(normalizedKey);
      const file = bucket.file(normalizedKey, {
        generation: metadata.generation,
      });
      try {
        const [body] = await file.download({ decompress: false });
        return {
          ...objectMetadata(metadata),
          body,
          bucketName,
          contentLength: body.byteLength,
          key: normalizedKey,
        };
      } catch (error) {
        if (hasStatus(error, 404)) {
          throw new StorageObjectNotFoundError(normalizedKey);
        }
        throw error;
      }
    },
    async getObjectStream(key) {
      const normalizedKey = normalizeStorageKey(key);
      const metadata = await readMetadata(normalizedKey);
      // Read the same generation for which we are returning length and type.
      const file = bucket.file(normalizedKey, {
        generation: metadata.generation,
      });
      return {
        ...objectMetadata(metadata),
        bucketName,
        key: normalizedKey,
        stream: Readable.toWeb(
          file.createReadStream({ decompress: false }),
        ) as ReadableStream<Uint8Array>,
      };
    },
    async headObject(key) {
      const normalizedKey = normalizeStorageKey(key);
      try {
        const metadata = await readMetadata(normalizedKey);
        return {
          ...objectMetadata(metadata),
          bucketName,
          exists: true,
          key: normalizedKey,
        };
      } catch (error) {
        if (error instanceof StorageObjectNotFoundError) {
          return { bucketName, exists: false, key: normalizedKey };
        }
        throw error;
      }
    },
    async putObject(input) {
      const key = normalizeStorageKey(input.key);
      const body = Buffer.from(
        input.body.buffer,
        input.body.byteOffset,
        input.body.byteLength,
      );
      try {
        await bucket.file(key).save(body, {
          contentType: input.contentType,
          resumable: false,
          // A zero generation match allows only the first writer to win.
          preconditionOpts: input.keepExisting
            ? { ifGenerationMatch: 0 }
            : undefined,
        });
      } catch (error) {
        if (!input.keepExisting || !hasStatus(error, 412)) {
          throw error;
        }
      }
      return { bucketName, key };
    },
  };
}

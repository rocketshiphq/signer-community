import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { CRC32C, Storage } from "@google-cloud/storage";

import { resolveStorageDriver, supportsDirectUploads } from "./driver.ts";
import { createGcsStorageService } from "./gcs.ts";
import { StorageObjectNotFoundError } from "./types.ts";

test("GCS is explicitly selected and requires a bucket", () => {
  assert.equal(resolveStorageDriver({ GCS_BUCKET: "private-files" }), "local");
  const env = {
    BLOB_READ_WRITE_TOKEN: "not-used",
    STORAGE_DRIVER: "gcs",
  };
  assert.equal(resolveStorageDriver(env), "gcs");
  assert.equal(supportsDirectUploads(env), false);
  assert.throws(() => createGcsStorageService({ env: {} }), /GCS_BUCKET/);
});

test("the storage SDK sends private conditional writes and streams the stored bytes", async (t) => {
  const calls: { method?: string; url: URL; body?: string }[] = [];
  const pdf = Buffer.from("%PDF test fixture");
  const crc = new CRC32C();
  crc.update(pdf);
  const crc32c = crc.toString();
  const metadata = {
    contentType: "application/pdf",
    crc32c,
    etag: "test-etag",
    generation: "123",
    size: String(pdf.length),
  };
  let stored = false;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://localhost");
    const call = {
      method: request.method,
      url,
      body: undefined as string | undefined,
    };
    calls.push(call);
    const json = (status: number, value: object) =>
      response
        .writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(value));
    const error = (status: number) =>
      json(status, { error: { code: status, message: "test error" } });

    if (request.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      call.body = Buffer.concat(chunks).toString();
      if (url.searchParams.get("name") === "forbidden.pdf") return error(403);
      if (url.searchParams.get("ifGenerationMatch") === "0" && stored)
        return error(412);
      stored = true;
      return json(200, metadata);
    }
    if (!stored) return error(404);
    if (request.method === "DELETE") {
      stored = false;
      return response.writeHead(204).end();
    }
    if (url.searchParams.get("alt") === "media") {
      return response
        .writeHead(200, {
          "content-length": pdf.length,
          "content-type": metadata.contentType,
          "x-goog-hash": `crc32c=${crc32c}`,
        })
        .end(pdf);
    }
    return json(200, metadata);
  });
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  const client = new Storage({
    apiEndpoint: `http://127.0.0.1:${address.port}`,
  });
  const storage = createGcsStorageService({
    client,
    env: { GCS_BUCKET: "private-files" },
  });

  const key = "envelopes/one.pdf";
  const input = { body: pdf, contentType: metadata.contentType, key };
  assert.deepEqual(await storage.putObject({ ...input, keepExisting: true }), {
    bucketName: "private-files",
    key,
  });
  await storage.putObject({ ...input, keepExisting: true });
  await storage.putObject(input);
  await assert.rejects(
    storage.putObject({ ...input, key: "forbidden.pdf", keepExisting: true }),
    { code: 403 },
  );
  assert.deepEqual(
    calls
      .slice(0, 3)
      .map(({ url }) => url.searchParams.get("ifGenerationMatch")),
    ["0", "0", null],
  );
  assert.equal(calls[0]?.url.searchParams.has("predefinedAcl"), false);
  assert.match(calls[0]?.body ?? "", /%PDF test fixture/);

  assert.equal((await storage.headObject(key)).contentLength, pdf.length);
  assert.deepEqual(Buffer.from((await storage.getObject(key)).body), pdf);
  const streamed = await storage.getObjectStream(key);
  assert.equal(streamed.contentType, "application/pdf");
  assert.deepEqual(
    Buffer.from(await new Response(streamed.stream).arrayBuffer()),
    pdf,
  );
  assert.equal(calls.at(-1)?.url.searchParams.get("generation"), "123");

  await storage.deleteObject(key);
  await storage.deleteObject(key);
  assert.equal((await storage.headObject(key)).exists, false);
  await assert.rejects(storage.getObject(key), StorageObjectNotFoundError);
  await assert.rejects(
    storage.getObjectStream(key),
    StorageObjectNotFoundError,
  );
});

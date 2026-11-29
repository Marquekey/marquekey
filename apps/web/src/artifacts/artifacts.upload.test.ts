import assert from "node:assert/strict";
import { test } from "node:test";
import "../infra/testing.tsx";

const { exceedsLimit, uploadArtifactFile } = await import("./artifacts.upload.ts");

function fileOf(size: number) {
  const state = { reads: 0 };
  const file = new File(["x"], "app.tar.gz");
  Object.defineProperty(file, "size", { value: size });
  Object.defineProperty(file, "arrayBuffer", {
    value: () => {
      state.reads += 1;
      return Promise.resolve(new ArrayBuffer(1));
    },
  });
  return { file, state };
}

test("a file over the instance limit is refused before it is read for the checksum", async () => {
  const { file, state } = fileOf(5_000);
  assert.equal(exceedsLimit(file, 4_000), true);
  assert.equal(exceedsLimit(file, 5_000), false);
  assert.equal(exceedsLimit(file, null), false);
  await assert.rejects(uploadArtifactFile("art_1", "any", file, { maxBytes: 4_000 }), { code: "artifact_too_large" });
  assert.equal(state.reads, 0);
});

test("closing the dialog aborts the upload in flight", async () => {
  const { file } = fileOf(10);
  const controller = new AbortController();
  const original = globalThis.fetch;
  let seenSignal: AbortSignal | null | undefined;
  let calls = 0;
  globalThis.fetch = ((_path: string, init?: RequestInit) => {
    calls += 1;
    if (calls === 1) {
      return Promise.resolve(
        Response.json({
          id: "arf_1",
          upload: { method: "PUT", url: "https://s3.example.test/file", headers: {}, needsCredential: false },
        }),
      );
    }
    seenSignal = init?.signal;
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  }) as typeof fetch;
  try {
    const pending = uploadArtifactFile("art_1", "any", file, { maxBytes: 100, signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(seenSignal, controller.signal);
  } finally {
    globalThis.fetch = original;
  }
});

test("the dashboard uploads through the API even when the storage hands out a presigned bucket URL", async () => {
  const { file } = fileOf(1);
  const original = globalThis.fetch;
  const calls: { path: string; init: RequestInit | undefined }[] = [];
  globalThis.fetch = ((path: string, init?: RequestInit) => {
    calls.push({ path, init });
    if (calls.length === 1) {
      return Promise.resolve(
        Response.json({
          id: "arf_1",
          upload: {
            method: "PUT",
            url: "https://bucket.s3.example.test/file?X-Amz-Signature=abc",
            headers: { "x-amz-checksum-sha256": "c2hh" },
            needsCredential: false,
          },
        }),
      );
    }
    return Promise.resolve(Response.json({ id: "arf_1" }));
  }) as typeof fetch;
  try {
    const stored = await uploadArtifactFile("art_1", "any", file, { maxBytes: 100 });
    assert.equal(calls[1]?.path, "/v1/artifacts/art_1/files/arf_1/content");
    assert.equal(calls[1]?.init?.method, "PUT");
    assert.equal(calls[1]?.init?.credentials, "same-origin");
    assert.equal("upload" in stored, false);
  } finally {
    globalThis.fetch = original;
  }
});

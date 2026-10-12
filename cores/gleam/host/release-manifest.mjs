// Phase 8: deterministic release artifact inventory and offline checksum gate.
// Hash manifests detect accidental damage, NOT malicious modification by
// someone with permission to edit both files and the manifest.
import {
  existsSync, lstatSync, readdirSync, readFileSync, writeFileSync,
} from "node:fs";
import { resolve, relative, join, sep } from "node:path";
import { createHash } from "node:crypto";

const MAX_FILES = 4_096;
const MAX_BYTES = 256 * 1024 * 1024;
const MANIFEST = "release-manifest.json";
const DIGEST = /^[a-f0-9]{64}$/;
const sha = input => createHash("sha256").update(input).digest("hex");

function filenames(directory) {
  const root = resolve(directory);
  const collected = [];
  function visit(current) {
    for (const item of readdirSync(current).sort()) {
      const full = join(current, item);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) throw Error("Release must not contain symlinks");
      if (st.isDirectory()) {
        visit(full);
      } else if (st.isFile()) {
        const rel = relative(root, full).split(sep).join("/");
        if (rel !== MANIFEST) {
          collected.push(rel);
          if (collected.length > MAX_FILES) throw Error("Release has too many files");
        }
      } else {
        throw Error("Release contains unsupported filesystem object");
      }
    }
  }
  visit(root);
  return collected.sort();
}

function inventory(directory) {
  let total = 0;
  return filenames(directory).map(path => {
    const bytes = readFileSync(join(directory, path));
    total += bytes.length;
    if (total > MAX_BYTES) throw Error("Release exceeds byte budget");
    return { path, bytes: bytes.length, sha256: sha(bytes) };
  });
}

function manifestHash(payload) {
  return sha(JSON.stringify(payload));
}

function validateManifest(doc) {
  if (!doc || doc.schema !== 1 || !Array.isArray(doc.files) ||
      doc.files.length > MAX_FILES || !DIGEST.test(doc.contentHash || "") ||
      typeof doc.packageVersion !== "string" ||
      doc.packageVersion.length > 50 ||
      typeof doc.sourceCommit !== "string" || doc.sourceCommit.length > 80 ||
      doc.contentHash !== manifestHash({
        schema: doc.schema,
        packageVersion: doc.packageVersion,
        sourceCommit: doc.sourceCommit,
        files: doc.files,
      })) {
    throw Error("Release manifest integrity invalid");
  }
  if (!doc.files.some(x => x.path === "host/cli.mjs") ||
      !doc.files.some(x => x.path === "host/worker.mjs") ||
      !doc.files.some(x => x.path === "package.json") ||
      !doc.files.some(x => x.path === "build/dev/javascript/eldritch_native/eldritch_native.mjs")) {
    throw Error("Release is missing required entrypoints");
  }
}

export function createReleaseManifest(
  directory, { sourceCommit = "unrecorded" } = {},
) {
  const root = resolve(directory);
  if (existsSync(join(root, MANIFEST))) {
    throw Error("Release manifest already exists; package into a fresh directory");
  }
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const payload = {
    schema: 1,
    packageVersion: String(pkg.version),
    sourceCommit,
    files: inventory(root),
  };
  const result = {
    ...payload,
    contentHash: manifestHash(payload),
  };
  validateManifest(result);
  writeFileSync(join(root, MANIFEST), JSON.stringify(result, null, 2) + "\n",
    { encoding: "utf8", flag: "wx", mode: 0o600 });
  return {
    schema: 1, fileCount: result.files.length,
    sourceCommit, version: result.packageVersion, contentHash: result.contentHash,
  };
}

export function verifyRelease(directory) {
  const root = resolve(directory);
  const manifestFile = join(root, MANIFEST);
  if (!existsSync(manifestFile) || lstatSync(manifestFile).isSymbolicLink()) {
    throw Error("Release integrity manifest missing or invalid");
  }
  const doc = JSON.parse(readFileSync(manifestFile, "utf8"));
  validateManifest(doc);
  const actual = inventory(root);
  if (JSON.stringify(actual) !== JSON.stringify(doc.files)) {
    throw Error("Release content checksum mismatch, missing files or unexpected files");
  }
  return {
    valid: true, fileCount: actual.length,
    version: doc.packageVersion, sourceCommit: doc.sourceCommit,
    contentHash: doc.contentHash,
    signed: false,
    note: "Integrity manifest detects accidental changes; it is not a signature or trusted provenance.",
  };
}

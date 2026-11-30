import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync,
  realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants, gzipSync, gunzipSync } from "node:zlib";

const hashedAsset = /^[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.(?:js|css|svg)$/;
const startupAsset = /^(?:index|AgentCenter|AgentDevelopmentWorkbench|agent-development)-[A-Za-z0-9_-]{8,}\.(?:js|css)$/;
const failure = (code) => Object.assign(new Error(code), { code, safeCompressionError: true });
const requireThat = (condition, code) => { if (!condition) throw failure(code); };
function optionalStat(file) {
  try { return lstatSync(file); }
  catch (error) { if (error.code === "ENOENT") return undefined; throw error; }
}
function regularFile(info) {
  return info?.isFile() && !info.isSymbolicLink() && info.nlink === 1;
}
function assertDirectory(directory) {
  const info = optionalStat(directory);
  requireThat(info?.isDirectory() && !info.isSymbolicLink(), "STATIC_DIRECTORY_REQUIRED");
  // Canonical paths prevent parent symlinks from moving the selected tree.
  requireThat(realpathSync(directory) === directory, "STATIC_SYMLINK_REFUSED");
}
function readAsset(file) {
  const descriptor = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    requireThat(regularFile(fstatSync(descriptor)), "STATIC_FILE_REQUIRED");
    return readFileSync(descriptor);
  } finally { closeSync(descriptor); }
}

function verifyStaticEncoding(source, compressed, decode, encoding) {
  requireThat(Buffer.isBuffer(source) && source.byteLength > 0 && Buffer.isBuffer(compressed), `INVALID_STATIC_${encoding}_INPUT`);
  let restored;
  try {
    restored = decode(compressed, { maxOutputLength: source.byteLength });
  } catch { throw failure(`STATIC_${encoding}_VERIFICATION_FAILED`); }
  requireThat(restored.equals(source), `STATIC_${encoding}_CONTENT_MISMATCH`);
}

export const verifyStaticGzip = (source, compressed) => verifyStaticEncoding(source, compressed, gunzipSync, "GZIP");
export const verifyStaticBrotli = (source, compressed) => verifyStaticEncoding(source, compressed, brotliDecompressSync, "BROTLI");

function saveSidecar(directory, sidecar, bytes) {
  const existing = optionalStat(sidecar);
  requireThat(!existing || regularFile(existing), "STATIC_SIDECAR_INVALID");
  if (!bytes) {
    if (existing) unlinkSync(sidecar);
    return Boolean(existing);
  }
  if (existing && readAsset(sidecar).equals(bytes)) return false;
  const temporary = `${sidecar}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, bytes, { mode: 0o644, flag: "wx" });
    assertDirectory(directory);
    renameSync(temporary, sidecar);
  } finally { if (optionalStat(temporary)) unlinkSync(temporary); }
  return false;
}

// Only immediate, content-hashed text assets are eligible. Sidecars for unrelated
// files, HTML, APIs, font/image binaries and absent originals are never touched.
export function compressV2Static({ webDistDirectory, minBytes = 1024 } = {}) {
  requireThat(typeof webDistDirectory === "string" && isAbsolute(webDistDirectory) &&
    resolve(webDistDirectory) === webDistDirectory && basename(webDistDirectory) === "web-dist", "INVALID_STATIC_DIRECTORY");
  requireThat(Number.isSafeInteger(minBytes) && minBytes >= 1, "INVALID_MINIMUM_BYTES");
  try {
    assertDirectory(webDistDirectory);
    const assetsDirectory = join(webDistDirectory, "assets");
    assertDirectory(assetsDirectory);
    const candidates = [];
    // Validate every entry and every target sidecar before producing any output.
    for (const name of readdirSync(assetsDirectory).sort()) {
      const file = join(assetsDirectory, name), info = lstatSync(file);
      requireThat(!info.isSymbolicLink(), "STATIC_SYMLINK_REFUSED");
      if (!hashedAsset.test(name)) continue;
      requireThat(regularFile(info), "STATIC_FILE_REQUIRED");
      const sidecar = `${file}.gz`, brotliSidecar = startupAsset.test(name) ? `${file}.br` : undefined;
      for (const target of [sidecar, brotliSidecar].filter(Boolean)) {
        const sidecarInfo = optionalStat(target);
        requireThat(!sidecarInfo || regularFile(sidecarInfo), "STATIC_SIDECAR_INVALID");
      }
      candidates.push({ file, sidecar, brotliSidecar });
    }
    const summary = { eligibleFiles: candidates.length, compressedFiles: 0, skippedSmallFiles: 0,
      skippedNoBenefitFiles: 0, removedSidecars: 0, sourceBytes: 0, compressedBytes: 0, savedBytes: 0,
      brotliFiles: 0, brotliBytes: 0, brotliSavedOverGzipBytes: 0, removedBrotliSidecars: 0 };
    for (const { file, sidecar, brotliSidecar } of candidates) {
      assertDirectory(assetsDirectory);
      const source = readAsset(file);
      summary.sourceBytes += source.byteLength;
      const compressed = source.byteLength >= minBytes ? gzipSync(source, { level: 9 }) : undefined;
      const gzip = compressed && compressed.byteLength < source.byteLength ? compressed : undefined;
      if (!gzip) {
        if (!compressed) summary.skippedSmallFiles++;
        else summary.skippedNoBenefitFiles++;
      } else {
        verifyStaticGzip(source, gzip);
        summary.compressedFiles++;
        summary.compressedBytes += gzip.byteLength;
        summary.savedBytes += source.byteLength - gzip.byteLength;
      }
      let brotli;
      if (brotliSidecar && gzip) {
        const candidate = brotliCompressSync(source, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } });
        if (candidate.byteLength < gzip.byteLength) {
          verifyStaticBrotli(source, candidate);
          brotli = candidate;
          summary.brotliFiles++;
          summary.brotliBytes += brotli.byteLength;
          summary.brotliSavedOverGzipBytes += gzip.byteLength - brotli.byteLength;
        }
      }
      if (saveSidecar(assetsDirectory, sidecar, gzip)) summary.removedSidecars++;
      if (brotliSidecar && saveSidecar(assetsDirectory, brotliSidecar, brotli)) summary.removedBrotliSidecars++;
    }
    return summary;
  } catch (error) {
    throw error.safeCompressionError ? error : failure("STATIC_COMPRESSION_IO_FAILED");
  }
}

function run() {
  requireThat(process.argv.length === 2, "INVALID_STATIC_COMPRESSION_ARGUMENTS");
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const summary = compressV2Static({ webDistDirectory: join(root, "web-dist") });
  // Build evidence only: no filenames, local paths or public performance claims.
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { run(); }
  catch (error) {
    process.stderr.write(`${JSON.stringify({ ok: false, code: error.safeCompressionError ? error.code : "STATIC_COMPRESSION_FAILED" })}\n`);
    process.exitCode = 1;
  }
}

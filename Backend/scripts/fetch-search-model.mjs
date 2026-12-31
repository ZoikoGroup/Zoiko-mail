/**
 * Puts the public chatbot's search model in place (about 35 MB, once).
 *
 *   npm run alet:model
 *
 * One fixed revision, and every file must match the digest written here, so a
 * changed or damaged download is refused. Files already in place are kept.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const NAME = "Xenova/bge-small-en-v1.5";
const REVISION = "ea104dacec62c0de699686887e3f920caeb4f3e3";
const FILES = {
  "config.json": "fa73f90bf92c8cace1fbcb709626306f2bdbc9ea3e5b5f94b440df9b6aa56350",
  "tokenizer.json": "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
  "tokenizer_config.json": "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3",
  "onnx/model_quantized.onnx": "6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4",
};

const digest = (data) => createHash("sha256").update(data).digest("hex");
for (const [file, expected] of Object.entries(FILES)) {
  const target = join(resolve(import.meta.dirname, "..", "models"), NAME, file);
  const present = await readFile(target).catch(() => null);
  if (present && digest(present) === expected) continue;
  const response = await fetch(`https://huggingface.co/${NAME}/resolve/${REVISION}/${file}`, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`${file}: ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  if (digest(data) !== expected) throw new Error(`${file} is not the expected file (${digest(data)})`);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(`${target}.part`, data);
  await rename(`${target}.part`, target);
  console.log(`${file} saved`);
}
console.log("The search model is ready.");

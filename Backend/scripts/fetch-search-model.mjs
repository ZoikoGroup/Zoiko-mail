/**
 * Puts the public chatbot's own models in place, once: the one that searches the
 * guides (about 35 MB) and the voice that reads answers aloud (about 95 MB).
 *
 *   npm run alet:model
 *
 * One fixed revision of each, and every file must match the digest written here, so a
 * changed or damaged download is refused. Files already in place are kept.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const MODELS = [
  {
    name: "Xenova/bge-small-en-v1.5",
    revision: "ea104dacec62c0de699686887e3f920caeb4f3e3",
    files: {
      "config.json": "fa73f90bf92c8cace1fbcb709626306f2bdbc9ea3e5b5f94b440df9b6aa56350",
      "tokenizer.json": "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
      "tokenizer_config.json": "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3",
      "onnx/model_quantized.onnx": "6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4",
    },
  },
  {
    name: "onnx-community/Kokoro-82M-v1.0-ONNX",
    revision: "1939ad2a8e416c0acfeecc08a694d14ef25f2231",
    files: {
      "config.json": "df34b4f930b23447cd4dc410fabfb42eb3f24e803e6c3f97d618fb359380a36f",
      "tokenizer.json": "77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34",
      "tokenizer_config.json": "be1cb066d6ef6b074b3f15e6a6dd21ac88ff3cdaedf325f0aaed686c70f75d20",
      "onnx/model_quantized.onnx": "fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478",
    },
  },
];

const digest = (data) => createHash("sha256").update(data).digest("hex");
const wanted = MODELS.flatMap(({ name, revision, files }) => Object.entries(files).map(([file, expected]) => ({ name, revision, file, expected })));
for (const { name, revision, file, expected } of wanted) {
  const target = join(resolve(import.meta.dirname, "..", "models"), name, file);
  const present = await readFile(target).catch(() => null);
  if (present && digest(present) === expected) continue;
  const response = await fetch(`https://huggingface.co/${name}/resolve/${revision}/${file}`, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`${file}: ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  if (digest(data) !== expected) throw new Error(`${file} is not the expected file (${digest(data)})`);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(`${target}.part`, data);
  await rename(`${target}.part`, target);
  console.log(`${name}/${file} saved`);
}
console.log("The chatbot's models are ready.");

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const iconPath = new URL("../public/icons/dchat-mark.svg", import.meta.url);
const svg = await readFile(iconPath);
await writeFile(new URL("../public/favicon.svg", import.meta.url), svg);
for (const [filename, size] of [["apple-touch-icon.png", 180], ["icon-192.png", 192], ["icon-512.png", 512]]) {
  await sharp(svg).resize(size, size).png().toFile(fileURLToPath(new URL(`../public/icons/${filename}`, import.meta.url)));
}
const maskable = Buffer.from(svg.toString().replace('rx="152"', 'rx="0"'));
await sharp(maskable).resize(512, 512).png().toFile(fileURLToPath(new URL("../public/icons/icon-maskable-512.png", import.meta.url)));

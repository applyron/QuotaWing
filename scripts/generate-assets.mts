import sharp from 'sharp';
import icongen from 'icon-gen';
import path from 'node:path';
import fs from 'node:fs';

const imagesDir = path.resolve('images');
const inventory = JSON.parse(fs.readFileSync('scripts/asset-inventory.json', 'utf8')) as {
  generatorSource: string;
  traySource: string;
  runtimeMirrors: Array<{ source: string; target: string; owner: string }>;
};

async function generate() {
  const logo = fs.readFileSync(inventory.generatorSource);
  const iconPath = path.join(imagesDir, 'icon.png');
  await sharp(logo).resize(1024, 1024).png().toFile(iconPath);
  await sharp(inventory.traySource, { density: 288 })
    .resize(64, 64)
    .png()
    .toFile(path.join(imagesDir, 'tray.png'));
  await icongen(iconPath, imagesDir, {
    report: true,
    ico: { name: 'icon', sizes: [16, 24, 32, 48, 64, 128, 256] },
  });
  for (const { source, target } of inventory.runtimeMirrors) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  }
}

generate().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const sharp = require('sharp');
const { processImage } = require('../utils/imageProcessor');

const fixturePath = path.resolve(__dirname, '..', '..', '20261209_143305.heic');

test('processes the supplied HEIC fixture as JPEG with thumbnail', { skip: !fs.existsSync(fixturePath) }, async () => {
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'itam-heic-test-'));
  const inputPath = path.join(tempDir, 'fixture.heic');
  await fs.promises.copyFile(fixturePath, inputPath);

  try {
    const result = await processImage(inputPath, 'HEIC fixture', 0);
    const original = await sharp(result.originalPath).metadata();
    const thumbnail = await sharp(result.thumbnailPath).metadata();

    assert.equal(original.format, 'jpeg');
    assert.equal(original.width, 1536);
    assert.equal(original.height, 2048);
    assert.equal(thumbnail.format, 'jpeg');
    assert.equal(thumbnail.width, 300);
    assert.equal(thumbnail.height, 300);
    assert.match(result.originalName, /\.jpg$/);
    assert.match(result.thumbnailName, /^thumb_.*\.jpg$/);
    assert.equal(fs.existsSync(inputPath), false);
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  }
});

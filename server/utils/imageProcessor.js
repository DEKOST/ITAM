const sharp = require('sharp');
const heicConvert = require('heic-convert');
const path = require('path');
const fs = require('fs');
const { randomUUID } = require('crypto');

const MAX_INPUT_PIXELS = 40e6;

function transliterate(text) {
  const ru = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z', и: 'i',
    й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
    у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
    э: 'e', ю: 'yu', я: 'ya', А: 'A', Б: 'B', В: 'V', Г: 'G', Д: 'D', Е: 'E', Ё: 'Yo',
    Ж: 'Zh', З: 'Z', И: 'I', Й: 'Y', К: 'K', Л: 'L', М: 'M', Н: 'N', О: 'O', П: 'P',
    Р: 'R', С: 'S', Т: 'T', У: 'U', Ф: 'F', Х: 'H', Ц: 'Ts', Ч: 'Ch', Ш: 'Sh', Щ: 'Sch',
    Ъ: '', Ы: 'Y', Ь: '', Э: 'E', Ю: 'Yu', Я: 'Ya'
  };
  return text.split('').map(char => ru[char] || char).join('');
}

function createFileName(equipmentName, originalExt = '') {
  let transliterated = transliterate(equipmentName)
    .replace(/[^a-zA-Z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .toLowerCase();
  if (!transliterated) transliterated = 'photo';
  return transliterated + originalExt;
}

function isHeicPath(inputPath) {
  return ['.heic', '.heif'].includes(path.extname(inputPath).toLowerCase());
}

async function readImageBuffer(inputPath) {
  const input = await fs.promises.readFile(inputPath);
  if (!isHeicPath(inputPath)) return input;

  try {
    return await heicConvert({ buffer: input, format: 'JPEG', quality: 0.9 });
  } catch (error) {
    const decoderError = new Error(
      'HEIC/HEIF не удалось декодировать. Файл должен использовать HEVC и содержать встроенный поддерживаемый декодер.'
    );
    decoderError.code = 'IMAGE_DECODER_ERROR';
    decoderError.cause = error;
    throw decoderError;
  }
}

async function createThumbnail(input, outputPath, size = 300) {
  await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize(size, size, { fit: 'cover', position: 'center' })
    .jpeg({ quality: 85 })
    .toFile(outputPath);
  return true;
}

async function compressImage(input, outputPath) {
  const metadata = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  if (!metadata.format || !metadata.width || !metadata.height) {
    const error = new Error('Не удалось определить формат или размеры изображения');
    error.code = 'IMAGE_DECODER_ERROR';
    throw error;
  }

  await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 88, progressive: true, mozjpeg: true })
    .toFile(outputPath);
  return metadata;
}

async function processImage(originalPath, equipmentName, photoCount = 0) {
  const dir = path.dirname(originalPath);
  const baseName = `${createFileName(equipmentName)}_${randomUUID()}`;
  const suffix = photoCount === 0 ? '' : `_${String(photoCount + 1).padStart(2, '0')}`;
  const newName = `${baseName}${suffix}.jpg`;
  const thumbnailName = `${baseName}${suffix}.jpg`;
  const newPath = path.join(dir, newName);
  const thumbnailPath = path.join(dir, `thumb_${thumbnailName}`);

  try {
    const input = await readImageBuffer(originalPath);
    await compressImage(input, newPath);
    await createThumbnail(input, thumbnailPath, 300);
    await fs.promises.unlink(originalPath);
    return {
      originalPath: newPath,
      thumbnailPath,
      originalName: newName,
      thumbnailName: `thumb_${thumbnailName}`
    };
  } catch (error) {
    for (const outputPath of [originalPath, newPath, thumbnailPath]) {
      if (fs.existsSync(outputPath)) await fs.promises.unlink(outputPath).catch(() => {});
    }
    if (!error.code) error.code = 'IMAGE_PROCESSING_ERROR';
    throw error;
  }
}

module.exports = { transliterate, createFileName, createThumbnail, compressImage, processImage };

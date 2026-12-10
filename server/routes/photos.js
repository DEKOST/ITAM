const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../db');
const { authMiddleware, adminMiddleware } = require('../middleware/auth');
const { processImage } = require('../utils/imageProcessor');

router.get('/photo/:photoId', authMiddleware, (req, res, next) => {
  const photo = db.prepare('SELECT file_path, thumbnail_path FROM equipment_photos WHERE id = ?').get(req.params.photoId);
  if (!photo) return res.status(404).end();
  const selectedPath = req.query.thumbnail === '1' ? photo.thumbnail_path : photo.file_path;
  if (!selectedPath) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=3600');
  const uploadRoot = path.resolve(__dirname, '..', 'uploads');
  const relativePath = selectedPath.replace(/^[/\\]+/, '').replace(/^uploads[/\\]+/i, '');
  const absolutePath = path.resolve(uploadRoot, relativePath);
  if (!absolutePath.startsWith(`${uploadRoot}${path.sep}`)) return res.status(404).end();
  res.sendFile(absolutePath, error => {
    if (error) next(error);
  });
});

// Создаём папку для загрузки фотографий если её нет
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads', 'equipment');
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

// Настройка multer для загрузки файлов
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (req, file, cb) => {
    // Временное имя - будет переименовано после обработки
    const tempName = `temp_${uuidv4()}${path.extname(file.originalname)}`;
    cb(null, tempName);
  }
});

// Фильтр для разрешённых типов файлов
const fileFilter = (req, file, cb) => {
  const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp', 'image/heic', 'image/heif'];
  const extension = path.extname(file.originalname).toLowerCase();
  const allowedExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.heif'];
  if (allowedTypes.includes(file.mimetype) || allowedExtensions.includes(extension)) {
    cb(null, true);
  } else {
    cb(new Error('Недопустимый тип файла. Разрешены: JPEG, PNG, GIF, WebP, HEIC, HEIF'), false);
  }
};

const upload = multer({
  storage: storage,
  fileFilter: fileFilter,
  limits: {
    fileSize: 10 * 1024 * 1024 // 10 MB
  }
});

// Все маршруты требуют авторизации
router.use(authMiddleware);

// Получить основные фотографии для всего оборудования (один запрос)
router.get('/photos/primary', (req, res) => {
  try {
    const photos = db.prepare(`
      SELECT id, equipment_id
      FROM equipment_photos
      WHERE is_primary = 1
    `).all();

    // Преобразуем в объект { equipment_id: file_path }
    // Используем thumbnail_path если есть, иначе file_path
    const result = {};
    photos.forEach(photo => {
      result[photo.equipment_id] = `/api/photo/${photo.id}?thumbnail=1`;
    });

    // Добавляем заголовки кэширования
    res.set('Cache-Control', 'no-store');
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Получить список фотографий оборудования
router.get('/equipment/:id/photos', (req, res) => {
  try {
    const photos = db.prepare(`
      SELECT * FROM equipment_photos 
      WHERE equipment_id = ? 
      ORDER BY is_primary DESC, created_at ASC
    `).all(req.params.id);

    // Добавляем заголовки кэширования
    res.set('Cache-Control', 'no-store');
    res.json(photos.map(photo => ({ ...photo, file_path: `/api/photo/${photo.id}`, thumbnail_path: `/api/photo/${photo.id}?thumbnail=1` })));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Функция для транслитерации и создания безопасного имени файла
function sanitizeFilename(name) {
  // Транслитерация русских букв в латинские
  const translitMap = {
    'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'yo',
    'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm',
    'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u',
    'ф': 'f', 'х': 'h', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'sch',
    'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya',
    'А': 'A', 'Б': 'B', 'В': 'V', 'Г': 'G', 'Д': 'D', 'Е': 'E', 'Ё': 'Yo',
    'Ж': 'Zh', 'З': 'Z', 'И': 'I', 'Й': 'Y', 'К': 'K', 'Л': 'L', 'М': 'M',
    'Н': 'N', 'О': 'O', 'П': 'P', 'Р': 'R', 'С': 'S', 'Т': 'T', 'У': 'U',
    'Ф': 'F', 'Х': 'H', 'Ц': 'Ts', 'Ч': 'Ch', 'Ш': 'Sh', 'Щ': 'Sch',
    'Ъ': '', 'Ы': 'Y', 'Ь': '', 'Э': 'E', 'Ю': 'Yu', 'Я': 'Ya'
  };
  
  let result = '';
  for (let char of name) {
    if (translitMap[char] !== undefined) {
      result += translitMap[char];
    } else if (/[a-zA-Z0-9]/.test(char)) {
      result += char.toLowerCase();
    } else if (/\s/.test(char)) {
      result += '_';
    }
  }
  
  // Удаляем множественные подчеркивания
  result = result.replace(/_+/g, '_');
  // Удаляем подчеркивания в начале и конце
  result = result.replace(/^_+|_+$/g, '');
  
  return result || 'photo';
}

// Функция для генерации уникального имени файла
function generateUniqueFilename(baseName, extension, directory) {
  let filename = `${baseName}${extension}`;
  let counter = 1;
  
  while (fs.existsSync(path.join(directory, filename))) {
    filename = `${baseName}_${String(counter).padStart(2, '0')}${extension}`;
    counter++;
  }
  
  return filename;
}

// Загрузить фотографию
router.post('/equipment/:id/photos', adminMiddleware, upload.single('photo'), async (req, res) => {
  let processed;
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Файл не был загружен' });
    }

    // Проверяем существование оборудования
    const equipment = db.prepare('SELECT id, name FROM equipment WHERE id = ?').get(req.params.id);
    if (!equipment) {
      // Удаляем загруженный файл
      fs.unlinkSync(req.file.path);
      return res.status(404).json({ error: 'Оборудование не найдено' });
    }

    // Проверяем, есть ли уже фотографии
    const photoCount = db.prepare('SELECT COUNT(*) as count FROM equipment_photos WHERE equipment_id = ?').get(req.params.id);
    const isPrimary = photoCount.count === 0 ? 1 : 0; // Первая фотография становится основной
    
    // Обрабатываем изображение (проверка, сжатие, JPEG-нормализация и миниатюра)
    processed = await processImage(req.file.path, equipment.name, photoCount.count);

    const photoId = uuidv4();
    const relativePath = `/uploads/equipment/${path.basename(processed.originalPath)}`;
    const relativeThumbnailPath = processed.thumbnailPath ? `/uploads/equipment/${path.basename(processed.thumbnailPath)}` : null;
    
    // Получаем размер обработанного файла
    const stats = fs.statSync(processed.originalPath);

    db.prepare(`
      INSERT INTO equipment_photos (id, equipment_id, filename, original_name, file_path, thumbnail_path, file_size, mime_type, is_primary, uploaded_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      photoId,
      req.params.id,
      processed.originalName,
      req.file.originalname,
      relativePath,
      relativeThumbnailPath,
      stats.size,
      'image/jpeg',
      isPrimary,
      req.user.id
    );

    const photo = db.prepare('SELECT * FROM equipment_photos WHERE id = ?').get(photoId);
    res.status(201).json(photo);
  } catch (error) {
    const pathsToRemove = [req.file?.path, processed?.originalPath, processed?.thumbnailPath];
    for (const filePath of pathsToRemove) {
      if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
    }
    const imageError = ['IMAGE_PROCESSING_ERROR', 'IMAGE_DECODER_ERROR'].includes(error.code);
    const status = imageError ? 400 : 500;
    res.status(status).json({ error: imageError ? error.message : 'Внутренняя ошибка обработки изображения' });
  }
});

// Установить фотографию как основную
router.patch('/equipment/:id/photos/:photoId/primary', adminMiddleware, (req, res) => {
  try {
    // Проверяем существование фотографии
    const photo = db.prepare('SELECT * FROM equipment_photos WHERE id = ? AND equipment_id = ?')
      .get(req.params.photoId, req.params.id);
    
    if (!photo) {
      return res.status(404).json({ error: 'Фотография не найдена' });
    }

    // Снимаем основную со всех фотографий этого оборудования
    db.prepare('UPDATE equipment_photos SET is_primary = 0 WHERE equipment_id = ?')
      .run(req.params.id);

    // Устанавливаем выбранную фотографию как основную
    db.prepare('UPDATE equipment_photos SET is_primary = 1 WHERE id = ?')
      .run(req.params.photoId);

    const updatedPhoto = db.prepare('SELECT * FROM equipment_photos WHERE id = ?').get(req.params.photoId);
    res.json(updatedPhoto);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Удалить фотографию
router.delete('/equipment/:id/photos/:photoId', adminMiddleware, (req, res) => {
  try {
    const photo = db.prepare('SELECT * FROM equipment_photos WHERE id = ? AND equipment_id = ?')
      .get(req.params.photoId, req.params.id);
    
    if (!photo) {
      return res.status(404).json({ error: 'Фотография не найдена' });
    }

    // Удаляем оригинальный файл с диска
    const filePath = path.join(__dirname, '..', photo.file_path);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }

    // Удаляем миниатюру с диска если она есть
    if (photo.thumbnail_path) {
      const thumbnailPath = path.join(__dirname, '..', photo.thumbnail_path);
      if (fs.existsSync(thumbnailPath)) {
        fs.unlinkSync(thumbnailPath);
      }
    }

    // Удаляем запись из БД
    db.prepare('DELETE FROM equipment_photos WHERE id = ?').run(req.params.photoId);

    // Если удалённая фотография была основной, назначаем новую основную
    if (photo.is_primary) {
      const nextPhoto = db.prepare(`
        SELECT id FROM equipment_photos 
        WHERE equipment_id = ? 
        ORDER BY created_at ASC 
        LIMIT 1
      `).get(req.params.id);

      if (nextPhoto) {
        db.prepare('UPDATE equipment_photos SET is_primary = 1 WHERE id = ?').run(nextPhoto.id);
      }
      res.json({ success: true, primary_photo_id: nextPhoto?.id || null });
    } else {
      const primaryPhoto = db.prepare('SELECT id FROM equipment_photos WHERE equipment_id = ? AND is_primary = 1').get(req.params.id);
      res.json({ success: true, primary_photo_id: primaryPhoto?.id || null });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Обработка ошибок multer
router.use((error, req, res, next) => {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'Размер файла превышает 10 MB' });
    }
    return res.status(400).json({ error: error.message });
  }
  if (error.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'Размер файла превышает допустимый лимит 10 MB' });
  }
  if (error) {
    return res.status(400).json({ error: error.message });
  }
  next();
});

module.exports = router;

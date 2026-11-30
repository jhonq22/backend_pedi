// backend/routes/examenesRealizadosRoutes.js
const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const verificarToken = require('../middlewares/authMiddleware');
const inyectarAuditoria = require('../middlewares/auditMiddleware');
const {
  EVALUACIONES_DIR,
  ensureUploadDirs,
  subirArchivoEvaluacion,
  listarPorPaciente,
  eliminarArchivoEvaluacion
} = require('../controllers/examenesRealizadosController');

const ALLOWED_MIMES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp'
]);

const ALLOWED_EXT_REGEX = /\.(pdf|jpe?g|png|webp)$/i;

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    ensureUploadDirs();
    cb(null, EVALUACIONES_DIR);
  },
  filename: (req, file, cb) => {
    const cleanName = String(file.originalname || 'archivo').replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1e4)}-${cleanName}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  fileFilter: (req, file, cb) => {
    const mimeOk = ALLOWED_MIMES.has(String(file.mimetype || '').toLowerCase());
    const extOk = ALLOWED_EXT_REGEX.test(path.extname(file.originalname || ''));
    if (mimeOk && extOk) {
      return cb(null, true);
    }
    return cb(new Error('Formato no permitido. Solo se aceptan archivos PDF o imágenes (JPG, PNG, WEBP).'));
  }
});

const handleUpload = (req, res, next) => {
  upload.single('archivo')(req, res, (err) => {
    if (err) {
      const msg =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'El archivo excede el tamaño máximo permitido de 10 MB.'
          : (err.message || 'Error al procesar el archivo adjunto.');
      return res.status(400).json({ status: 'error', message: msg });
    }
    return next();
  });
};

router.post('/upload', verificarToken, inyectarAuditoria, handleUpload, subirArchivoEvaluacion);
router.get('/paciente/:paciente_id', verificarToken, listarPorPaciente);
router.delete('/:id', verificarToken, inyectarAuditoria, eliminarArchivoEvaluacion);

module.exports = router;

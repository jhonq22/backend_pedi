// backend/routes/precargaReferenciaRoutes.js
const express = require('express');
const router = express.Router();
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const precargaController = require('../controllers/precargaReferenciaController');
const verificarToken = require('../middlewares/authMiddleware');
const inyectarAuditoria = require('../middlewares/auditMiddleware');

const dirDocs = path.join(__dirname, '../archivos/referencias');
if (!fs.existsSync(dirDocs)) {
    fs.mkdirSync(dirDocs, { recursive: true });
}

const storageDocs = multer.diskStorage({
    destination: (req, file, cb) => cb(null, dirDocs),
    filename: (req, file, cb) => {
        const cleanName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
        cb(null, `${Date.now()}-${Math.round(Math.random() * 1e4)}-${cleanName}`);
    }
});

const uploadRefDoc = multer({
    storage: storageDocs,
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const allowed = /\.(pdf|jpg|jpeg|png|webp)$/i;
        if (allowed.test(path.extname(file.originalname || ''))) {
            return cb(null, true);
        }
        cb(new Error('Formato no permitido. Adjunte archivos PDF o imágenes (JPG, PNG, WEBP).'));
    }
});

// Permitir acceso únicamente a rol_id = 1 (Admin), rol_id = 2 (Red de Enlace) o rol_id = 6 (Centro de Referencia)
const verificarRolReferencia = (req, res, next) => {
    const rolId = Number(req.usuario?.rol_id);
    if (rolId === 1 || rolId === 2 || rolId === 6) {
        return next();
    }
    return res.status(403).json({
        status: 'error',
        message: 'Acceso restringido al módulo de Referencias.'
    });
};

// Permitir lectura de detalle de referencia también a Consulta (rol 4) y Hospitalización (rol 5) para vista PDF
const verificarRolLeerReferencia = (req, res, next) => {
    const rolId = Number(req.usuario?.rol_id);
    if (rolId === 1 || rolId === 2 || rolId === 4 || rolId === 5 || rolId === 6) {
        return next();
    }
    return res.status(403).json({
        status: 'error',
        message: 'Acceso restringido al detalle de Referencias.'
    });
};

// Rol 2 (Red de Enlace) solo puede consultar y actualizar, nunca crear nuevas precargas
const verificarRolCrearPrecarga = (req, res, next) => {
    const rolId = Number(req.usuario?.rol_id);
    if (rolId === 1 || rolId === 6) {
        return next();
    }
    return res.status(403).json({
        status: 'error',
        message: 'Su rol no tiene permisos para crear nuevas precargas de referencia.'
    });
};

router.get('/catalogos', verificarToken, verificarRolReferencia, precargaController.getCatalogosPrecarga);
router.get('/buscar-paciente', verificarToken, verificarRolReferencia, precargaController.buscarPacientePorDocumento);
router.get('/precarga', verificarToken, verificarRolReferencia, precargaController.listarHistoricoReferencias);
router.get('/precarga/:id', verificarToken, verificarRolLeerReferencia, precargaController.getReferenciaPorId);
router.post('/precarga', verificarToken, verificarRolCrearPrecarga, inyectarAuditoria, precargaController.crearPrecargaReferencia);
router.put('/precarga/:id', verificarToken, verificarRolReferencia, inyectarAuditoria, precargaController.actualizarPrecargaReferencia);

// Documentos adjuntos (referencia_documento)
router.post('/documentos/upload', verificarToken, verificarRolReferencia, inyectarAuditoria, (req, res, next) => {
    uploadRefDoc.single('archivo')(req, res, (err) => {
        if (err) {
            return res.status(400).json({ status: 'error', message: err.message || 'Error al procesar archivo adjunto.' });
        }
        next();
    });
}, precargaController.subirDocumentoReferencia);
router.get('/documentos/:docId/ver', verificarToken, verificarRolReferencia, precargaController.verDocumentoReferencia);
router.get('/documentos/:docId/descargar', verificarToken, verificarRolReferencia, precargaController.descargarDocumentoReferencia);
router.delete('/documentos/:docId', verificarToken, verificarRolReferencia, precargaController.eliminarDocumentoReferencia);

module.exports = router;

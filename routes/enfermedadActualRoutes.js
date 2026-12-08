// backend/routes/enfermedadActualRoutes.js
const express = require('express');
const router = express.Router();
const enfermedadActualController = require('../controllers/enfermedadActualController');
const verificarToken = require('../middlewares/authMiddleware');
const inyectarAuditoria = require('../middlewares/auditMiddleware');

router.get('/:id/enfermedad-actual', verificarToken, enfermedadActualController.getEnfermedadActual);
router.post('/:id/enfermedad-actual', verificarToken, inyectarAuditoria, enfermedadActualController.saveEnfermedadActual);
router.put('/:id/enfermedad-actual', verificarToken, inyectarAuditoria, enfermedadActualController.saveEnfermedadActual);
router.delete('/:id/enfermedad-actual', verificarToken, inyectarAuditoria, enfermedadActualController.deleteEnfermedadActual);

module.exports = router;

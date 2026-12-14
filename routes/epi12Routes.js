// backend/routes/epi12Routes.js
const express = require('express');
const router = express.Router();
const epi12Controller = require('../controllers/epi12Controller');
const verificarToken = require('../middlewares/authMiddleware');
const inyectarAuditoria = require('../middlewares/auditMiddleware');

const verificarRolEpi12 = (req, res, next) => {
  const rolId = Number(req.usuario?.rol_id);
  if (rolId === 1 || rolId === 3 || rolId === 4) {
    return next();
  }
  return res.status(403).json({
    status: 'error',
    message: 'Acceso restringido al módulo EPI 12 (Información de Salud y Consulta).'
  });
};

router.get('/catalogos', verificarToken, verificarRolEpi12, epi12Controller.getCatalogos);
router.get('/consulta-diaria', verificarToken, verificarRolEpi12, epi12Controller.getConsultaDiaria);
router.post('/upsert', verificarToken, verificarRolEpi12, inyectarAuditoria, epi12Controller.upsertRegistro);
router.post('/upsert-lote', verificarToken, verificarRolEpi12, inyectarAuditoria, epi12Controller.upsertLote);
router.get('/', verificarToken, verificarRolEpi12, epi12Controller.getRegistros);
router.get('/:id', verificarToken, verificarRolEpi12, epi12Controller.getRegistroPorId);
router.put('/:id', verificarToken, verificarRolEpi12, inyectarAuditoria, epi12Controller.actualizarRegistro);

module.exports = router;

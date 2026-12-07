// backend/routes/epi12Routes.js
const express = require('express');
const router = express.Router();
const epi12Controller = require('../controllers/epi12Controller');
const verificarToken = require('../middlewares/authMiddleware');
const inyectarAuditoria = require('../middlewares/auditMiddleware');

const verificarRolInformacionSalud = (req, res, next) => {
  const rolId = Number(req.usuario?.rol_id);
  if (rolId === 1 || rolId === 3) {
    return next();
  }
  return res.status(403).json({
    status: 'error',
    message: 'Acceso restringido al módulo EPI 12 (Información de Salud).'
  });
};

router.get('/catalogos', verificarToken, verificarRolInformacionSalud, epi12Controller.getCatalogos);
router.get('/consulta-diaria', verificarToken, verificarRolInformacionSalud, epi12Controller.getConsultaDiaria);
router.post('/upsert', verificarToken, verificarRolInformacionSalud, inyectarAuditoria, epi12Controller.upsertRegistro);
router.post('/upsert-lote', verificarToken, verificarRolInformacionSalud, inyectarAuditoria, epi12Controller.upsertLote);
router.get('/', verificarToken, verificarRolInformacionSalud, epi12Controller.getRegistros);
router.get('/:id', verificarToken, verificarRolInformacionSalud, epi12Controller.getRegistroPorId);
router.post('/', verificarToken, verificarRolInformacionSalud, inyectarAuditoria, epi12Controller.crearRegistro);
router.put('/:id', verificarToken, verificarRolInformacionSalud, inyectarAuditoria, epi12Controller.actualizarRegistro);
router.delete('/:id', verificarToken, verificarRolInformacionSalud, inyectarAuditoria, epi12Controller.eliminarRegistro);

module.exports = router;

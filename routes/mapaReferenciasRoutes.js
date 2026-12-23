// backend/routes/mapaReferenciasRoutes.js
const express = require('express');
const router = express.Router();
const mapaReferenciasController = require('../controllers/mapaReferenciasController');
const verificarToken = require('../middlewares/authMiddleware');

/**
 * Permisos: Administrador (1), Red de Enlace (2), Información de Salud (3) y Consulta (4)
 */
const verificarRolMapaReferencias = (req, res, next) => {
    const rolId = Number(req.usuario?.rol_id);
    if (![1, 2, 3, 4].includes(rolId)) {
        return res.status(403).json({
            status: 'error',
            message: 'Acceso denegado: no posee permisos para visualizar el Mapa Nacional de Referencias.'
        });
    }
    return next();
};

router.get('/catalogos', verificarToken, verificarRolMapaReferencias, mapaReferenciasController.getCatalogosMapa);
router.get('/', verificarToken, verificarRolMapaReferencias, mapaReferenciasController.getMapaReferenciasAnalytics);

module.exports = router;

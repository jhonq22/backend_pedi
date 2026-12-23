// backend/routes/graficosReporteRoutes.js
const express = require('express');
const router = express.Router();
const graficosReporteController = require('../controllers/graficosReporteController');
const verificarToken = require('../middlewares/authMiddleware');

/**
 * Permisos: Administrador (1), Red de Enlace (2), Información de Salud (3) y Consulta (4)
 */
const verificarRolGraficos = (req, res, next) => {
    const rolId = Number(req.usuario?.rol_id);
    if (![1, 2, 3, 4].includes(rolId)) {
        return res.status(403).json({
            status: 'error',
            message: 'Acceso denegado: no posee permisos para visualizar los Gráficos Estadísticos.'
        });
    }
    return next();
};

router.get('/', verificarToken, verificarRolGraficos, graficosReporteController.getGraficosResumen);

module.exports = router;

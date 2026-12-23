// backend/routes/reporteConsultaRoutes.js
const express = require('express');
const router = express.Router();
const reporteConsultaController = require('../controllers/reporteConsultaController');
const verificarToken = require('../middlewares/authMiddleware');

/**
 * Permisos estrictos: Rol 4 (Consulta) y Rol 1 (Administrador)
 */
const verificarRolReportesConsulta = (req, res, next) => {
    const rolId = Number(req.usuario?.rol_id);
    if (rolId !== 4 && rolId !== 1) {
        return res.status(403).json({
            status: 'error',
            message: 'Acceso denegado: los reportes clínicos corresponden al rol de Consulta.'
        });
    }
    return next();
};

router.get('/pacientes-atendidos', verificarToken, verificarRolReportesConsulta, reporteConsultaController.getPacientesAtendidos);
router.get('/pacientes-egresados', verificarToken, verificarRolReportesConsulta, reporteConsultaController.getPacientesEgresados);
router.get('/expediente/:id', verificarToken, verificarRolReportesConsulta, reporteConsultaController.getExpedienteReporteConsulta);

module.exports = router;

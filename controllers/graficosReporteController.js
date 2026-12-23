// backend/controllers/graficosReporteController.js
const db = require('../config/db');

/**
 * GET /api/reportes/graficos
 * Devuelve estadísticas sencillas y consolidadas del sistema para la vista de Gráficos (propuesta médica)
 */
const getGraficosResumen = async (req, res) => {
    try {
        const { fecha_inicio, fecha_fin } = req.query;

        const solConds = ['p.estatus = 1'];
        const solParams = [];
        if (fecha_inicio) {
            solConds.push('DATE(COALESCE(rs.fecha_referencia, rs.fecha_solicitud, rs.fecha_creacion)) >= ?');
            solParams.push(fecha_inicio);
        }
        if (fecha_fin) {
            solConds.push('DATE(COALESCE(rs.fecha_referencia, rs.fecha_solicitud, rs.fecha_creacion)) <= ?');
            solParams.push(fecha_fin);
        }
        const solWhere = solConds.join(' AND ');

        const [
            [totalPacientesRow],
            [tendenciaMensualRows],
            [gruposEtariosRows],
            [generoRows],
            [topDiagnosticosRows],
            [prioridadRows],
            [estatusRows],
            [modulosActividadRow]
        ] = await Promise.all([
            // 1. Total pacientes activos
            db.query('SELECT COUNT(*) AS total FROM paciente WHERE estatus = 1'),

            // 2. Tendencia mensual de solicitudes/referencias (últimos 12 meses con datos)
            db.query(
                `SELECT
                    DATE_FORMAT(COALESCE(rs.fecha_referencia, rs.fecha_solicitud, DATE(rs.fecha_creacion)), '%Y-%m') AS periodo,
                    COUNT(*) AS total
                 FROM registro_solicitud rs
                 INNER JOIN paciente p ON rs.paciente_id = p.id
                 WHERE ${solWhere}
                   AND COALESCE(rs.fecha_referencia, rs.fecha_solicitud, DATE(rs.fecha_creacion)) IS NOT NULL
                 GROUP BY DATE_FORMAT(COALESCE(rs.fecha_referencia, rs.fecha_solicitud, DATE(rs.fecha_creacion)), '%Y-%m')
                 ORDER BY periodo ASC
                 LIMIT 12`,
                solParams
            ),

            // 3. Distribución de pacientes por grupo etario pediátrico
            db.query(
                `SELECT
                    CASE
                        WHEN p.fecha_nacimiento IS NULL THEN 'Sin fecha'
                        WHEN TIMESTAMPDIFF(DAY, p.fecha_nacimiento, CURDATE()) < 30 THEN 'Recién nacido (<1m)'
                        WHEN TIMESTAMPDIFF(MONTH, p.fecha_nacimiento, CURDATE()) < 24 THEN 'Lactante (1-23m)'
                        WHEN TIMESTAMPDIFF(YEAR, p.fecha_nacimiento, CURDATE()) BETWEEN 2 AND 5 THEN 'Preescolar (2-5a)'
                        WHEN TIMESTAMPDIFF(YEAR, p.fecha_nacimiento, CURDATE()) BETWEEN 6 AND 11 THEN 'Escolar (6-11a)'
                        WHEN TIMESTAMPDIFF(YEAR, p.fecha_nacimiento, CURDATE()) BETWEEN 12 AND 18 THEN 'Adolescente (12-18a)'
                        ELSE 'Mayor de 18 años'
                    END AS grupo,
                    CASE
                        WHEN p.fecha_nacimiento IS NULL THEN 7
                        WHEN TIMESTAMPDIFF(DAY, p.fecha_nacimiento, CURDATE()) < 30 THEN 1
                        WHEN TIMESTAMPDIFF(MONTH, p.fecha_nacimiento, CURDATE()) < 24 THEN 2
                        WHEN TIMESTAMPDIFF(YEAR, p.fecha_nacimiento, CURDATE()) BETWEEN 2 AND 5 THEN 3
                        WHEN TIMESTAMPDIFF(YEAR, p.fecha_nacimiento, CURDATE()) BETWEEN 6 AND 11 THEN 4
                        WHEN TIMESTAMPDIFF(YEAR, p.fecha_nacimiento, CURDATE()) BETWEEN 12 AND 18 THEN 5
                        ELSE 6
                    END AS orden_grupo,
                    COUNT(*) AS total
                 FROM paciente p
                 WHERE p.estatus = 1
                 GROUP BY grupo, orden_grupo
                 ORDER BY orden_grupo ASC`
            ),

            // 4. Distribución por género
            db.query(
                `SELECT
                    UPPER(COALESCE(NULLIF(TRIM(p.sexo), ''), NULLIF(TRIM(s.nombre), ''), 'NO ESPECIFICADO')) AS genero,
                    COUNT(*) AS total
                 FROM paciente p
                 LEFT JOIN lista_tipo_general s ON p.sexo_id = s.id
                 WHERE p.estatus = 1
                 GROUP BY genero
                 ORDER BY total DESC`
            ),

            // 5. Top 8 diagnósticos / cardiopatías más frecuentes
            db.query(
                `SELECT
                    UPPER(COALESCE(NULLIF(TRIM(ltg.nombre), ''), NULLIF(TRIM(rs.diagnostico_motivo), ''), NULLIF(TRIM(rs.dx_cardiologico_texto), ''), 'NO ESPECIFICADO')) AS diagnostico,
                    COUNT(*) AS total
                 FROM registro_solicitud rs
                 INNER JOIN paciente p ON rs.paciente_id = p.id
                 LEFT JOIN lista_tipo_general ltg ON rs.diagnostico_motivo_id = ltg.id
                 WHERE ${solWhere}
                 GROUP BY diagnostico
                 ORDER BY total DESC
                 LIMIT 8`,
                solParams
            ),

            // 6. Referencias por prioridad clínica
            db.query(
                `SELECT
                    UPPER(COALESCE(NULLIF(TRIM(rs.prioridad_solicitada), ''), 'RUTINARIA')) AS prioridad,
                    COUNT(*) AS total
                 FROM registro_solicitud rs
                 INNER JOIN paciente p ON rs.paciente_id = p.id
                 WHERE ${solWhere}
                 GROUP BY prioridad
                 ORDER BY total DESC`,
                solParams
            ),

            // 7. Solicitudes por estatus
            db.query(
                `SELECT
                    UPPER(COALESCE(NULLIF(TRIM(rs.estatus), ''), 'PENDIENTE')) AS estatus,
                    COUNT(*) AS total
                 FROM registro_solicitud rs
                 INNER JOIN paciente p ON rs.paciente_id = p.id
                 WHERE ${solWhere}
                 GROUP BY estatus
                 ORDER BY total DESC`,
                solParams
            ),

            // 8. Actividad clínica por módulo (volumen de registros clínicos en Consulta)
            db.query(
                `SELECT
                    (SELECT COUNT(*) FROM historia_enfermedad_actual WHERE estatus = 1) AS enfermedad_actual,
                    (SELECT COUNT(*) FROM historia_antecedente) AS antecedentes,
                    (SELECT COUNT(*) FROM historia_examen_fisico) AS examen_fisico,
                    (SELECT COUNT(*) FROM estudio_radiografia) AS radiografias,
                    (SELECT COUNT(*) FROM estudio_cateterismo) AS cateterismos,
                    (SELECT COUNT(*) FROM procedimiento_quirurgico) AS cirugias_cv,
                    (SELECT COUNT(*) FROM laboratorio_estudio) AS laboratorios,
                    (SELECT COUNT(*) FROM evolucion_diaria) AS evoluciones,
                    (SELECT COUNT(*) FROM egreso_hospitalario) AS egresos`
            )
        ]);

        const act = modulosActividadRow[0] || {};
        const totalSolicitudes = prioridadRows.reduce((acc, r) => acc + Number(r.total || 0), 0);
        const totalEstudiosProc =
            Number(act.radiografias || 0) +
            Number(act.cateterismos || 0) +
            Number(act.cirugias_cv || 0) +
            Number(act.laboratorios || 0);

        const actividadModulos = [
            { modulo: 'Enfermedad Actual', total: Number(act.enfermedad_actual || 0) },
            { modulo: 'Antecedentes', total: Number(act.antecedentes || 0) },
            { modulo: 'Examen Físico', total: Number(act.examen_fisico || 0) },
            { modulo: 'Radiografías', total: Number(act.radiografias || 0) },
            { modulo: 'Cateterismo', total: Number(act.cateterismos || 0) },
            { modulo: 'Cirugía CV', total: Number(act.cirugias_cv || 0) },
            { modulo: 'Laboratorios', total: Number(act.laboratorios || 0) },
            { modulo: 'Evolución Diaria', total: Number(act.evoluciones || 0) },
            { modulo: 'Egreso Hospitalario', total: Number(act.egresos || 0) }
        ];

        res.json({
            status: 'success',
            data: {
                kpis: {
                    total_pacientes: Number(totalPacientesRow[0]?.total || 0),
                    total_solicitudes: totalSolicitudes,
                    total_egresos: Number(act.egresos || 0),
                    total_estudios_procedimientos: totalEstudiosProc
                },
                tendencia_mensual: tendenciaMensualRows.map((r) => ({
                    periodo: r.periodo,
                    total: Number(r.total || 0)
                })),
                grupos_etarios: gruposEtariosRows.map((r) => ({
                    grupo: r.grupo,
                    total: Number(r.total || 0)
                })),
                distribucion_genero: generoRows.map((r) => ({
                    genero: r.genero,
                    total: Number(r.total || 0)
                })),
                top_diagnosticos: topDiagnosticosRows.map((r) => ({
                    diagnostico: r.diagnostico,
                    total: Number(r.total || 0)
                })),
                por_prioridad: prioridadRows.map((r) => ({
                    prioridad: r.prioridad,
                    total: Number(r.total || 0)
                })),
                por_estatus: estatusRows.map((r) => ({
                    estatus: r.estatus,
                    total: Number(r.total || 0)
                })),
                actividad_modulos: actividadModulos
            }
        });
    } catch (error) {
        console.error('Error al generar datos de gráficos del sistema:', error);
        res.status(500).json({
            status: 'error',
            message: 'Error interno al consultar estadísticas de gráficos',
            error: error.message
        });
    }
};

module.exports = {
    getGraficosResumen
};

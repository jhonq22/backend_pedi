// backend/controllers/mapaReferenciasController.js
const db = require('../config/db');

const limpiarHistoria = (v) =>
    String(v || '')
        .trim()
        .toUpperCase()
        .replace(/^V-?(?=\d)/i, '');

/**
 * Construye condiciones WHERE parametrizadas compartidas por todas las consultas del tablero
 */
const buildFilterClause = (query) => {
    const conditions = ['p.estatus = 1'];
    const params = [];

    if (query.fecha_inicio) {
        conditions.push('DATE(COALESCE(rs.fecha_referencia, rs.fecha_solicitud, rs.fecha_creacion)) >= ?');
        params.push(query.fecha_inicio);
    }
    if (query.fecha_fin) {
        conditions.push('DATE(COALESCE(rs.fecha_referencia, rs.fecha_solicitud, rs.fecha_creacion)) <= ?');
        params.push(query.fecha_fin);
    }
    if (query.estado_id) {
        conditions.push('e.id_estado = ?');
        params.push(Number(query.estado_id));
    }
    if (query.centro_salud_id) {
        conditions.push('rs.centro_salud_id = ?');
        params.push(Number(query.centro_salud_id));
    }
    if (query.diagnostico_id) {
        conditions.push('rs.diagnostico_motivo_id = ?');
        params.push(Number(query.diagnostico_id));
    }
    if (query.prioridad) {
        conditions.push('UPPER(TRIM(COALESCE(rs.prioridad_solicitada, \'\'))) = UPPER(TRIM(?))');
        params.push(query.prioridad);
    }
    if (query.estatus) {
        conditions.push('UPPER(TRIM(COALESCE(rs.estatus, \'\'))) = UPPER(TRIM(?))');
        params.push(query.estatus);
    }

    return {
        whereSql: conditions.join(' AND '),
        params
    };
};

// JOIN robusto de estados: soporta tanto estado_residencia_id como texto estado_residencia (ej. 'DISTRITO CAPITAL' o 'Vargas')
const BASE_FROM_JOIN = `
    FROM registro_solicitud rs
    INNER JOIN paciente p ON rs.paciente_id = p.id
    LEFT JOIN estados e ON (
        p.estado_residencia_id = e.id_estado
        OR (
            p.estado_residencia_id IS NULL
            AND p.estado_residencia IS NOT NULL
            AND TRIM(p.estado_residencia) <> ''
            AND (
                UPPER(TRIM(p.estado_residencia)) = UPPER(TRIM(e.estado))
                OR (UPPER(TRIM(p.estado_residencia)) = 'VARGAS' AND e.id_estado = 21)
            )
        )
    )
    LEFT JOIN municipios m ON p.municipio_residencia_id = m.id_municipio
    LEFT JOIN lista_centro_salud lcs ON rs.centro_salud_id = lcs.id
    LEFT JOIN lista_tipo_general ltg ON rs.diagnostico_motivo_id = ltg.id
`;

// Expresión SQL segura para convertir saturacion_o2 a número (usa {0,1} en vez de ? para evitar colisión con placeholders de mysql2)
const SPO2_NUM_EXPR = `
    CASE
        WHEN rs.saturacion_o2 IS NOT NULL
             AND TRIM(CAST(rs.saturacion_o2 AS CHAR)) REGEXP '^[0-9]+(\\.[0-9]+){0,1}$'
        THEN CAST(TRIM(CAST(rs.saturacion_o2 AS CHAR)) AS DECIMAL(5,2))
        ELSE NULL
    END
`;

/**
 * GET /api/reportes/mapa-referencias/catalogos
 * Devuelve catálogos para los filtros del tablero
 */
const getCatalogosMapa = async (req, res) => {
    try {
        const [[estados], [centros], [diagnosticos]] = await Promise.all([
            db.query('SELECT id_estado, estado, `iso_3166-2` AS iso FROM estados ORDER BY estado ASC'),
            db.query('SELECT id, TRIM(descripcion) AS descripcion FROM lista_centro_salud WHERE estatus = 1 ORDER BY descripcion ASC'),
            db.query(
                `SELECT id, nombre
                 FROM lista_tipo_general
                 WHERE tipo = 'diagnostico_motivo_cita' AND estatus = 1
                 ORDER BY nombre ASC`
            )
        ]);

        res.json({
            status: 'success',
            data: {
                estados,
                centros_salud: centros,
                diagnosticos,
                prioridades: ['Urgente', 'Prioritaria', 'Rutinaria'],
                estatus_lista: ['Pendiente', 'Programada', 'Atendida', 'Finalizada', 'Rechazada', 'Cancelada']
            }
        });
    } catch (error) {
        console.error('Error al cargar catálogos del mapa de referencias:', error);
        res.status(500).json({
            status: 'error',
            message: 'Error interno al consultar catálogos del mapa',
            error: error.message
        });
    }
};

/**
 * GET /api/reportes/mapa-referencias
 * Tablero analítico completo: Alertas prioritarias, Mapa por estado, Localización de pacientes,
 * Embudo de tiempos de espera (Red de Enlace) y Ranking de completitud por centro regional.
 */
const getMapaReferenciasAnalytics = async (req, res) => {
    try {
        const { whereSql, params } = buildFilterClause(req.query);

        // 1. Consulta de KPIs globales y base de alertas/localización/estados
        const sqlRegistros = `
            SELECT
                rs.id,
                rs.paciente_id,
                p.numero_historia_clinica,
                CONCAT_WS(' ', p.primer_nombre, p.segundo_nombre, p.primer_apellido, p.segundo_apellido) AS paciente_nombre,
                e.id_estado,
                e.estado AS estado_nombre,
                e.\`iso_3166-2\` AS iso_estado,
                COALESCE(NULLIF(TRIM(m.municipio), ''), NULLIF(TRIM(p.municipio_residencia), '')) AS municipio_nombre,
                NULLIF(TRIM(p.ciudad_residencia), '') AS ciudad_nombre,
                NULLIF(TRIM(p.parroquia_residencia), '') AS parroquia_nombre,
                rs.centro_salud_id,
                TRIM(BOTH '\n' FROM TRIM(BOTH '\r' FROM TRIM(COALESCE(NULLIF(TRIM(lcs.descripcion), ''), NULLIF(TRIM(rs.centro_origen_nombre), ''), 'Sin centro')))) AS centro_origen,
                COALESCE(NULLIF(TRIM(ltg.nombre), ''), NULLIF(TRIM(rs.diagnostico_motivo), ''), NULLIF(TRIM(rs.dx_cardiologico_texto), ''), 'NO ESPECIFICADO') AS diagnostico,
                ${SPO2_NUM_EXPR} AS saturacion_o2_num,
                COALESCE(NULLIF(TRIM(rs.prioridad_solicitada), ''), 'Rutinaria') AS prioridad_solicitada,
                COALESCE(rs.completitud_porcentaje, 0) AS completitud_porcentaje,
                COALESCE(NULLIF(TRIM(rs.estatus), ''), 'Pendiente') AS estatus,
                COALESCE(NULLIF(TRIM(rs.estado_referencia), ''), 'Borrador') AS estado_referencia,
                COALESCE(rs.fecha_referencia, rs.fecha_solicitud, DATE(rs.fecha_creacion)) AS fecha_referencia_base,
                rs.fecha_envio_referencia,
                rs.fecha_cita,
                rs.fecha_respuesta,
                GREATEST(0, DATEDIFF(CURDATE(), COALESCE(rs.fecha_referencia, rs.fecha_solicitud, DATE(rs.fecha_creacion)))) AS dias_espera
            ${BASE_FROM_JOIN}
            WHERE ${whereSql}
            ORDER BY
                (CASE WHEN UPPER(TRIM(COALESCE(rs.prioridad_solicitada, ''))) = 'URGENTE' THEN 0 ELSE 1 END) ASC,
                (${SPO2_NUM_EXPR} IS NOT NULL AND ${SPO2_NUM_EXPR} < 90) DESC,
                dias_espera DESC,
                rs.id DESC
        `;

        // 2. Consulta de Embudo y Tiempos de Espera (DATEDIFF cruzando registro_solicitud + referencia_historial)
        const sqlEmbudo = `
            SELECT
                COUNT(*) AS total_solicitudes,
                SUM(CASE
                    WHEN UPPER(TRIM(COALESCE(rs.estado_referencia, ''))) = 'ENVIADA'
                         OR rs.fecha_envio_referencia IS NOT NULL
                         OR h.fecha_enviada IS NOT NULL
                         OR UPPER(TRIM(COALESCE(rs.estatus, ''))) IN ('PROGRAMADA', 'CONFIRMADA', 'ATENDIDA', 'FINALIZADA')
                    THEN 1 ELSE 0
                END) AS etapa_enviada,
                SUM(CASE
                    WHEN rs.fecha_cita IS NOT NULL
                         OR h.fecha_programada IS NOT NULL
                         OR UPPER(TRIM(COALESCE(rs.estatus, ''))) IN ('PROGRAMADA', 'CONFIRMADA', 'ATENDIDA', 'FINALIZADA')
                    THEN 1 ELSE 0
                END) AS etapa_programada,
                SUM(CASE
                    WHEN UPPER(TRIM(COALESCE(rs.estatus, ''))) IN ('ATENDIDA', 'FINALIZADA')
                         OR h.fecha_atendida IS NOT NULL
                    THEN 1 ELSE 0
                END) AS etapa_atendida,
                SUM(CASE
                    WHEN UPPER(TRIM(COALESCE(rs.estatus, 'PENDIENTE'))) = 'PENDIENTE'
                         AND rs.fecha_cita IS NULL
                    THEN 1 ELSE 0
                END) AS etapa_pendiente,
                SUM(CASE
                    WHEN UPPER(TRIM(COALESCE(rs.estatus, ''))) IN ('RECHAZADA', 'CANCELADA')
                    THEN 1 ELSE 0
                END) AS etapa_rechazada,

                -- Promedio días: Enviada -> Programada
                ROUND(AVG(CASE
                    WHEN COALESCE(rs.fecha_cita, DATE(h.fecha_programada)) IS NOT NULL
                         AND COALESCE(DATE(rs.fecha_envio_referencia), DATE(h.fecha_enviada), rs.fecha_referencia, rs.fecha_solicitud) IS NOT NULL
                    THEN GREATEST(0, DATEDIFF(
                        COALESCE(rs.fecha_cita, DATE(h.fecha_programada)),
                        COALESCE(DATE(rs.fecha_envio_referencia), DATE(h.fecha_enviada), rs.fecha_referencia, rs.fecha_solicitud)
                    ))
                    ELSE NULL
                END), 1) AS avg_dias_enviada_programada,
                SUM(CASE
                    WHEN COALESCE(rs.fecha_cita, DATE(h.fecha_programada)) IS NOT NULL
                         AND COALESCE(DATE(rs.fecha_envio_referencia), DATE(h.fecha_enviada), rs.fecha_referencia, rs.fecha_solicitud) IS NOT NULL
                    THEN 1 ELSE 0
                END) AS n_enviada_programada,

                -- Promedio días: Programada -> Atendida
                ROUND(AVG(CASE
                    WHEN (UPPER(TRIM(COALESCE(rs.estatus, ''))) IN ('ATENDIDA', 'FINALIZADA') OR h.fecha_atendida IS NOT NULL)
                         AND COALESCE(rs.fecha_cita, DATE(h.fecha_programada)) IS NOT NULL
                    THEN GREATEST(0, DATEDIFF(
                        COALESCE(DATE(h.fecha_atendida), rs.fecha_respuesta, DATE(rs.fecha_actualizacion)),
                        COALESCE(rs.fecha_cita, DATE(h.fecha_programada))
                    ))
                    ELSE NULL
                END), 1) AS avg_dias_programada_atendida,
                SUM(CASE
                    WHEN (UPPER(TRIM(COALESCE(rs.estatus, ''))) IN ('ATENDIDA', 'FINALIZADA') OR h.fecha_atendida IS NOT NULL)
                         AND COALESCE(rs.fecha_cita, DATE(h.fecha_programada)) IS NOT NULL
                    THEN 1 ELSE 0
                END) AS n_programada_atendida,

                -- Tiempo total promedio de resolución (Enviada/Solicitud -> Atendida)
                ROUND(AVG(CASE
                    WHEN (UPPER(TRIM(COALESCE(rs.estatus, ''))) IN ('ATENDIDA', 'FINALIZADA') OR h.fecha_atendida IS NOT NULL)
                         AND COALESCE(DATE(rs.fecha_envio_referencia), DATE(h.fecha_enviada), rs.fecha_referencia, rs.fecha_solicitud) IS NOT NULL
                    THEN GREATEST(0, DATEDIFF(
                        COALESCE(DATE(h.fecha_atendida), rs.fecha_respuesta, DATE(rs.fecha_actualizacion)),
                        COALESCE(DATE(rs.fecha_envio_referencia), DATE(h.fecha_enviada), rs.fecha_referencia, rs.fecha_solicitud)
                    ))
                    ELSE NULL
                END), 1) AS avg_dias_total_resolucion,
                SUM(CASE
                    WHEN (UPPER(TRIM(COALESCE(rs.estatus, ''))) IN ('ATENDIDA', 'FINALIZADA') OR h.fecha_atendida IS NOT NULL)
                         AND COALESCE(DATE(rs.fecha_envio_referencia), DATE(h.fecha_enviada), rs.fecha_referencia, rs.fecha_solicitud) IS NOT NULL
                    THEN 1 ELSE 0
                END) AS n_total_resolucion
            ${BASE_FROM_JOIN}
            LEFT JOIN (
                SELECT
                    registro_solicitud_id,
                    MIN(CASE WHEN UPPER(TRIM(COALESCE(estado_nuevo, ''))) = 'ENVIADA' THEN fecha_creacion END) AS fecha_enviada,
                    MIN(CASE WHEN UPPER(TRIM(COALESCE(estado_nuevo, ''))) IN ('PROGRAMADA', 'CONFIRMADA')
                              OR LOWER(COALESCE(accion, '')) LIKE '%cita%'
                        THEN fecha_creacion END) AS fecha_programada,
                    MIN(CASE WHEN UPPER(TRIM(COALESCE(estado_nuevo, ''))) IN ('ATENDIDA', 'FINALIZADA') THEN fecha_creacion END) AS fecha_atendida
                FROM referencia_historial
                GROUP BY registro_solicitud_id
            ) h ON h.registro_solicitud_id = rs.id
            WHERE ${whereSql}
        `;

        // 3. Ranking de Calidad y Completitud por Centro de Salud
        const sqlCentros = `
            SELECT
                rs.centro_salud_id,
                TRIM(BOTH '\n' FROM TRIM(BOTH '\r' FROM TRIM(COALESCE(NULLIF(TRIM(lcs.descripcion), ''), NULLIF(TRIM(rs.centro_origen_nombre), ''), 'Sin centro')))) AS centro_nombre,
                COUNT(*) AS total_referencias,
                ROUND(AVG(COALESCE(rs.completitud_porcentaje, 0)), 1) AS completitud_promedio,
                SUM(CASE WHEN COALESCE(rs.completitud_porcentaje, 0) < 100 THEN 1 ELSE 0 END) AS referencias_incompletas,
                SUM(CASE WHEN UPPER(TRIM(COALESCE(rs.prioridad_solicitada, ''))) = 'URGENTE' THEN 1 ELSE 0 END) AS casos_urgentes,
                SUM(CASE WHEN (${SPO2_NUM_EXPR}) IS NOT NULL AND (${SPO2_NUM_EXPR}) < 90 THEN 1 ELSE 0 END) AS casos_hipoxemia
            ${BASE_FROM_JOIN}
            WHERE ${whereSql}
            GROUP BY
                rs.centro_salud_id,
                TRIM(BOTH '\n' FROM TRIM(BOTH '\r' FROM TRIM(COALESCE(NULLIF(TRIM(lcs.descripcion), ''), NULLIF(TRIM(rs.centro_origen_nombre), ''), 'Sin centro'))))
            ORDER BY completitud_promedio ASC, total_referencias DESC
        `;

        const [[registros], [embudoRows], [centrosRows]] = await Promise.all([
            db.query(sqlRegistros, params),
            db.query(sqlEmbudo, params),
            db.query(sqlCentros, params)
        ]);

        // Procesamiento determinista en memoria (exacto, sin llamadas extra, maneja NULLs con seguridad)
        const alertasPrioritarias = [];
        const estadosMap = new Map();
        const localidadesMap = new Map();
        const pacientesUnicos = new Set();

        let sumaCompletitud = 0;
        let sumaDiasEsperaActivas = 0;
        let conteoActivas = 0;
        let totalUrgentes = 0;
        let totalHipoxemia = 0;
        let sinEstadoCount = 0;

        for (const r of registros) {
            pacientesUnicos.add(r.paciente_id);
            const comp = Number(r.completitud_porcentaje) || 0;
            sumaCompletitud += comp;

            const spo2 = r.saturacion_o2_num !== null && r.saturacion_o2_num !== undefined
                ? Number(r.saturacion_o2_num)
                : null;
            const esUrgente = String(r.prioridad_solicitada || '').trim().toUpperCase() === 'URGENTE';
            const esHipoxemia = spo2 !== null && !Number.isNaN(spo2) && spo2 < 90;
            const estatusUpper = String(r.estatus || '').trim().toUpperCase();
            const esActiva = !['CANCELADA', 'RECHAZADA', 'ATENDIDA', 'FINALIZADA'].includes(estatusUpper);
            const diasEspera = r.dias_espera !== null && r.dias_espera !== undefined ? Number(r.dias_espera) : 0;

            if (esUrgente) totalUrgentes++;
            if (esHipoxemia) totalHipoxemia++;

            if (esActiva) {
                sumaDiasEsperaActivas += diasEspera;
                conteoActivas++;
            }

            const historiaLimpia = limpiarHistoria(r.numero_historia_clinica);
            const nombrePaciente = String(r.paciente_nombre || 'SIN NOMBRE').trim().toUpperCase();

            // 1. Alertas clínicas prioritarias (activas con Urgente o SpO2 < 90)
            if (esActiva && (esUrgente || esHipoxemia)) {
                let motivoAlerta = 'PRIORIDAD URGENTE';
                if (esUrgente && esHipoxemia) motivoAlerta = 'URGENTE + HIPOXEMIA (<90%)';
                else if (esHipoxemia) motivoAlerta = 'HIPOXEMIA (<90%)';

                alertasPrioritarias.push({
                    id: r.id,
                    paciente_id: r.paciente_id,
                    numero_historia_clinica: historiaLimpia,
                    paciente_nombre: nombrePaciente,
                    id_estado: r.id_estado,
                    estado: r.estado_nombre || 'Sin estado',
                    municipio: r.municipio_nombre || 'Sin municipio',
                    ciudad: r.ciudad_nombre || null,
                    centro_origen: r.centro_origen,
                    diagnostico: r.diagnostico,
                    saturacion_o2: spo2,
                    prioridad_solicitada: r.prioridad_solicitada,
                    dias_espera: diasEspera,
                    estatus: r.estatus,
                    estado_referencia: r.estado_referencia,
                    fecha_referencia: r.fecha_referencia_base,
                    motivo_alerta: motivoAlerta
                });
            }

            // 2. Agregación por Estado (Mapa Coroplético)
            if (r.id_estado && r.estado_nombre) {
                if (!estadosMap.has(r.id_estado)) {
                    estadosMap.set(r.id_estado, {
                        id_estado: r.id_estado,
                        estado: r.estado_nombre,
                        iso_3166_2: r.iso_estado,
                        total_solicitudes: 0,
                        pacientes_set: new Set(),
                        total_urgentes: 0,
                        total_hipoxemia: 0,
                        spo2_sum: 0,
                        spo2_count: 0,
                        dx_counts: new Map()
                    });
                }
                const st = estadosMap.get(r.id_estado);
                st.total_solicitudes++;
                st.pacientes_set.add(r.paciente_id);
                if (esUrgente) st.total_urgentes++;
                if (esHipoxemia) st.total_hipoxemia++;
                if (spo2 !== null && !Number.isNaN(spo2)) {
                    st.spo2_sum += spo2;
                    st.spo2_count++;
                }
                const dxKey = String(r.diagnostico || 'NO ESPECIFICADO').trim().toUpperCase();
                st.dx_counts.set(dxKey, (st.dx_counts.get(dxKey) || 0) + 1);
            } else {
                sinEstadoCount++;
            }

            // 3. Agrupación por Localización de Pacientes (estado + municipio + ciudad + parroquia)
            if (r.estado_nombre) {
                const locKey = [
                    r.id_estado || '',
                    String(r.municipio_nombre || '').trim().toUpperCase(),
                    String(r.ciudad_nombre || '').trim().toUpperCase(),
                    String(r.parroquia_nombre || '').trim().toUpperCase()
                ].join('|');

                if (!localidadesMap.has(locKey)) {
                    const partesEtiqueta = [r.parroquia_nombre, r.ciudad_nombre, r.municipio_nombre, r.estado_nombre].filter(Boolean);
                    localidadesMap.set(locKey, {
                        id_estado: r.id_estado,
                        estado: r.estado_nombre,
                        municipio: r.municipio_nombre || null,
                        ciudad: r.ciudad_nombre || null,
                        parroquia: r.parroquia_nombre || null,
                        etiqueta_ubicacion: partesEtiqueta.join(', '),
                        pacientes_set: new Set(),
                        total_solicitudes: 0,
                        total_urgentes: 0,
                        total_hipoxemia: 0,
                        spo2_sum: 0,
                        spo2_count: 0,
                        casos: []
                    });
                }
                const loc = localidadesMap.get(locKey);
                loc.pacientes_set.add(r.paciente_id);
                loc.total_solicitudes++;
                if (esUrgente) loc.total_urgentes++;
                if (esHipoxemia) loc.total_hipoxemia++;
                if (spo2 !== null && !Number.isNaN(spo2)) {
                    loc.spo2_sum += spo2;
                    loc.spo2_count++;
                }
                loc.casos.push({
                    id: r.id,
                    paciente_id: r.paciente_id,
                    numero_historia_clinica: historiaLimpia,
                    paciente_nombre: nombrePaciente,
                    diagnostico: r.diagnostico,
                    saturacion_o2: spo2,
                    prioridad_solicitada: r.prioridad_solicitada,
                    estatus: r.estatus,
                    centro_origen: r.centro_origen,
                    dias_espera: diasEspera,
                    fecha_referencia: r.fecha_referencia_base,
                    es_alerta: esActiva && (esUrgente || esHipoxemia)
                });
            }
        }

        const mapaEstados = Array.from(estadosMap.values())
            .map((st) => {
                const topCardiopatias = Array.from(st.dx_counts.entries())
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 3)
                    .map(([nombre, total]) => ({ nombre, total }));

                return {
                    id_estado: st.id_estado,
                    estado: st.estado,
                    iso_3166_2: st.iso_3166_2,
                    total_solicitudes: st.total_solicitudes,
                    total_pacientes: st.pacientes_set.size,
                    total_urgentes: st.total_urgentes,
                    total_hipoxemia: st.total_hipoxemia,
                    promedio_spo2: st.spo2_count > 0 ? Number((st.spo2_sum / st.spo2_count).toFixed(1)) : null,
                    top_cardiopatias: topCardiopatias
                };
            })
            .sort((a, b) => b.total_solicitudes - a.total_solicitudes);

        const localizacionPacientes = Array.from(localidadesMap.values())
            .map((loc) => ({
                id_estado: loc.id_estado,
                estado: loc.estado,
                municipio: loc.municipio,
                ciudad: loc.ciudad,
                parroquia: loc.parroquia,
                etiqueta_ubicacion: loc.etiqueta_ubicacion,
                total_pacientes: loc.pacientes_set.size,
                total_solicitudes: loc.total_solicitudes,
                total_urgentes: loc.total_urgentes,
                total_hipoxemia: loc.total_hipoxemia,
                tiene_alerta: loc.casos.some((c) => c.es_alerta),
                promedio_spo2: loc.spo2_count > 0 ? Number((loc.spo2_sum / loc.spo2_count).toFixed(1)) : null,
                casos: loc.casos
            }))
            .sort((a, b) => Number(b.tiene_alerta) - Number(a.tiene_alerta) || b.total_solicitudes - a.total_solicitudes);

        const emb = embudoRows[0] || {};
        const embudoRedEnlace = {
            etapas: {
                enviada: Number(emb.etapa_enviada || 0),
                programada: Number(emb.etapa_programada || 0),
                atendida: Number(emb.etapa_atendida || 0),
                pendiente: Number(emb.etapa_pendiente || 0),
                rechazada: Number(emb.etapa_rechazada || 0)
            },
            tiempos_promedio: {
                dias_enviada_a_programada: emb.avg_dias_enviada_programada !== null && emb.avg_dias_enviada_programada !== undefined
                    ? Number(emb.avg_dias_enviada_programada)
                    : null,
                n_enviada_programada: Number(emb.n_enviada_programada || 0),
                dias_programada_a_atendida: emb.avg_dias_programada_atendida !== null && emb.avg_dias_programada_atendida !== undefined
                    ? Number(emb.avg_dias_programada_atendida)
                    : null,
                n_programada_atendida: Number(emb.n_programada_atendida || 0),
                dias_total_resolucion: emb.avg_dias_total_resolucion !== null && emb.avg_dias_total_resolucion !== undefined
                    ? Number(emb.avg_dias_total_resolucion)
                    : null,
                n_total_resolucion: Number(emb.n_total_resolucion || 0)
            }
        };

        const completitudCentros = centrosRows.map((c) => ({
            centro_salud_id: c.centro_salud_id,
            centro_nombre: c.centro_nombre,
            total_referencias: Number(c.total_referencias || 0),
            completitud_promedio: Number(c.completitud_promedio || 0),
            referencias_incompletas: Number(c.referencias_incompletas || 0),
            casos_urgentes: Number(c.casos_urgentes || 0),
            casos_hipoxemia: Number(c.casos_hipoxemia || 0)
        }));

        const kpis = {
            total_referencias: registros.length,
            total_pacientes_unicos: pacientesUnicos.size,
            total_alertas_activas: alertasPrioritarias.length,
            total_urgentes: totalUrgentes,
            total_hipoxemia: totalHipoxemia,
            promedio_dias_espera: conteoActivas > 0 ? Number((sumaDiasEsperaActivas / conteoActivas).toFixed(1)) : 0,
            completitud_global: registros.length > 0 ? Number((sumaCompletitud / registros.length).toFixed(1)) : 0,
            estados_con_casos: mapaEstados.length,
            sin_estado_count: sinEstadoCount
        };

        res.json({
            status: 'success',
            data: {
                kpis,
                alertas_prioritarias: alertasPrioritarias,
                mapa_estados: mapaEstados,
                localizacion_pacientes: localizacionPacientes,
                embudo_red_enlace: embudoRedEnlace,
                completitud_centros: completitudCentros
            }
        });
    } catch (error) {
        console.error('Error al generar analítica del mapa de referencias:', error);
        res.status(500).json({
            status: 'error',
            message: 'Error interno al generar analítica del mapa de referencias',
            error: error.message
        });
    }
};

module.exports = {
    getCatalogosMapa,
    getMapaReferenciasAnalytics
};

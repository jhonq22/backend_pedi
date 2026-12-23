// backend/controllers/reporteConsultaController.js
const db = require('../config/db');
const { formatearEdadCondicional } = require('../helpers/edadHelper');

const safeJsonParse = (val, fallback = null) => {
    if (val === undefined || val === null || val === '') return fallback;
    if (typeof val === 'object') return val;
    try {
        return JSON.parse(val);
    } catch {
        return fallback;
    }
};

const limpiarHistoria = (v) =>
    String(v || '')
        .trim()
        .toUpperCase()
        .replace(/^V-?(?=\d)/i, '');

const unpackAntecedente = (row) => {
    if (!row) return null;
    return {
        ...row,
        presentacion_cc: safeJsonParse(row.presentacion_cc_json, []),
        intervenciones_cc: safeJsonParse(row.intervenciones_cc_json, []),
        estudios_cv_anormales: safeJsonParse(row.estudios_cv_anormales_json, []),
        estudios_cv_resultados: safeJsonParse(row.estudios_cv_resultados_json, {}),
        fiebre_reumatica_manifestaciones: safeJsonParse(row.fiebre_reumatica_manifestaciones_json, []),
        fiebre_reumatica_medicamentos: safeJsonParse(row.fiebre_reumatica_medicamentos_json, []),
        fiebre_reumatica_cirugia: safeJsonParse(row.fiebre_reumatica_cirugia_json, []),
        sindromes_geneticos: safeJsonParse(row.sindromes_geneticos_json, []),
        tipos_miopatia: safeJsonParse(row.tipos_miopatia_json, [])
    };
};

const unpackExamenFisico = (row) => {
    if (!row) return null;
    return {
        ...row,
        cranial_nerves: safeJsonParse(row.cranial_nerves_json, []),
        reflexes_matrix: safeJsonParse(row.reflexes_matrix_json, []),
        primitive_reflexes: safeJsonParse(row.primitive_reflexes_json, []),
        seccion_vitals: safeJsonParse(row.seccion_vitals_json, {}),
        seccion_general: safeJsonParse(row.seccion_general_json, {}),
        seccion_auscultacion: safeJsonParse(row.seccion_auscultacion_json, {}),
        seccion_other: safeJsonParse(row.seccion_other_json, {}),
        seccion_neuro_global: safeJsonParse(row.seccion_neuro_global_json, {}),
        seccion_pares_craneales: safeJsonParse(row.seccion_pares_craneales_json, {}),
        seccion_motricidad: safeJsonParse(row.seccion_motricidad_json, {}),
        seccion_sensibilidad: safeJsonParse(row.seccion_sensibilidad_json, {}),
        datos_completos: safeJsonParse(row.datos_completos_json, {})
    };
};

const unpackEgreso = (row) => {
    if (!row) return null;
    return {
        ...row,
        finalized: Boolean(row.finalized),
        admission_diagnosis_ids: safeJsonParse(row.admission_diagnosis_ids_json, []),
        consultation_ids: safeJsonParse(row.consultation_ids_json, []),
        discharge_procedure_links: safeJsonParse(row.discharge_procedure_links_json, []),
        cardiac_surgery_ids: safeJsonParse(row.cardiac_surgery_ids_json, []),
        cath_ids: safeJsonParse(row.cath_ids_json, []),
        ep_study_ids: safeJsonParse(row.ep_study_ids_json, []),
        complication_links: safeJsonParse(row.complication_links_json, []),
        discharge_lab_result_ids: safeJsonParse(row.discharge_lab_result_ids_json, []),
        discharge_other_imaging_ids: safeJsonParse(row.discharge_other_imaging_ids_json, []),
        discharge_diagnoses: safeJsonParse(row.discharge_diagnoses_json, []),
        discharge_medications: safeJsonParse(row.discharge_medications_json, []),
        device_ids_at_discharge: safeJsonParse(row.device_ids_at_discharge_json, []),
        home_equipment_required: safeJsonParse(row.home_equipment_required_json, []),
        home_feeding_route: safeJsonParse(row.home_feeding_route_json, []),
        warning_signs: safeJsonParse(row.warning_signs_json, []),
        pending_results: safeJsonParse(row.pending_results_json, []),
        followups: safeJsonParse(row.followups_json, []),
        datos_completos: safeJsonParse(row.datos_completos_json, null)
    };
};

const unpackEvolucion = (row) => {
    if (!row) return null;
    return {
        ...row,
        finalized: Boolean(row.finalized),
        current_symptoms: safeJsonParse(row.current_symptoms_json, []),
        nutrition_route: safeJsonParse(row.nutrition_route_json, []),
        clinical_events: safeJsonParse(row.clinical_events_json, []),
        medication_change_type: safeJsonParse(row.medication_change_type_json, []),
        active_devices: safeJsonParse(row.active_devices_json, []),
        drain_entries: safeJsonParse(row.drain_entries_json, []),
        active_problems: safeJsonParse(row.active_problems_json, []),
        discharge_barriers: safeJsonParse(row.discharge_barriers_json, []),
        datos_completos: safeJsonParse(row.datos_completos_json, null)
    };
};

const unpackRadiografia = (row) => ({
    ...row,
    devices: safeJsonParse(row.devices_json, []),
    datos_completos: safeJsonParse(row.datos_completos_json, null)
});

const unpackCateterismo = (row) => ({
    ...row,
    accesses: safeJsonParse(row.accesses_json, []),
    conditions: safeJsonParse(row.conditions_json, []),
    angiographies: safeJsonParse(row.angiographies_json, []),
    interventions: safeJsonParse(row.interventions_json, []),
    complications_list: safeJsonParse(row.complications_json, []),
    datos_completos: safeJsonParse(row.datos_completos_json, null)
});

const unpackCirugia = (row) => ({
    ...row,
    diagnoses: safeJsonParse(row.diagnoses_json, []),
    procedures: safeJsonParse(row.procedures_json, []),
    surgical_complications: safeJsonParse(row.surgical_complications_json, []),
    anesthesia_complications: safeJsonParse(row.anesthesia_complications_json, []),
    perfusion_complications: safeJsonParse(row.perfusion_complications_json, []),
    datos_completos: safeJsonParse(row.datos_completos_json, null)
});

/**
 * GET /api/reportes-consulta/pacientes-atendidos
 * Listado de pacientes atendidos (misma base que /api/agenda) con conteo de módulos clínicos diligenciados
 */
const getPacientesAtendidos = async (req, res) => {
    try {
        const { fecha_inicio, fecha_fin, estado, q } = req.query;

        let query = `
            SELECT
                rs.id,
                rs.id AS solicitud_id,
                rs.id AS registro_solicitud_id,
                rs.paciente_id,
                rs.centro_salud_id,
                TRIM(BOTH '\n' FROM TRIM(BOTH '\r' FROM TRIM(COALESCE(NULLIF(TRIM(rs.centro_origen_nombre), ''), cs.descripcion)))) AS centro_origen_nombre,
                cs.descripcion AS centro_salud_nombre,
                COALESCE(rs.fecha_cita, rs.fecha_solicitud) AS fecha_cita,
                rs.fecha_solicitud,
                rs.horario_cita,
                tc.nombre AS tipo_cita_nombre,
                rs.pediatra_responsable,
                COALESCE(tp.nombre, top.nombre) AS procedimiento_nombre,
                COALESCE(NULLIF(TRIM(rs.diagnostico_motivo), ''), td.nombre, rs.dx_cardiologico_texto) AS diagnostico_motivo,
                rs.dx_cardiologico_texto,
                rs.estatus,
                rs.observacion_general,
                p.numero_historia_clinica,
                p.estado_residencia,
                p.municipio_residencia,
                p.parroquia_residencia,
                p.direccion_completa,
                CONCAT_WS(' ', p.primer_nombre, p.segundo_nombre, p.primer_apellido, p.segundo_apellido) AS paciente_nombre_completo,
                p.primer_nombre,
                p.segundo_nombre,
                p.primer_apellido,
                p.segundo_apellido,
                p.fecha_nacimiento,
                p.edad_informada,
                p.unidad_edad_informada,
                p.tipo_documento,
                p.prefijo_documento,
                p.numero_documento,
                p.cedula_madre_prefijo,
                p.cedula_madre_numero,
                p.sexo,
                COALESCE(NULLIF(p.sexo, ''), s.nombre) AS sexo_nombre,
                (SELECT COUNT(*) FROM historia_enfermedad_actual hea WHERE hea.registro_solicitud_id = rs.id AND hea.estatus = 1) AS total_enfermedad_actual,
                (SELECT COUNT(*) FROM historia_antecedente ha WHERE ha.registro_solicitud_id = rs.id) AS total_antecedentes,
                (SELECT COUNT(*) FROM historia_examen_fisico hef WHERE hef.registro_solicitud_id = rs.id) AS total_examen_fisico,
                (SELECT COUNT(*) FROM estudio_radiografia er WHERE er.registro_solicitud_id = rs.id) AS total_radiografias,
                (SELECT COUNT(*) FROM estudio_cateterismo ec WHERE ec.registro_solicitud_id = rs.id) AS total_cateterismos,
                (SELECT COUNT(*) FROM procedimiento_quirurgico pq WHERE pq.registro_solicitud_id = rs.id) AS total_cirugias,
                (SELECT COUNT(*) FROM laboratorio_estudio le WHERE le.registro_solicitud_id = rs.id) AS total_laboratorios,
                (SELECT COUNT(*) FROM evolucion_diaria ed WHERE ed.registro_solicitud_id = rs.id) AS total_evoluciones,
                (SELECT COUNT(*) FROM egreso_hospitalario eh WHERE eh.registro_solicitud_id = rs.id) AS total_egresos,
                (SELECT COUNT(*) FROM expediente_cierre xc WHERE xc.registro_solicitud_id = rs.id) AS total_cierres
            FROM registro_solicitud rs
            INNER JOIN paciente p ON rs.paciente_id = p.id AND p.estatus = 1
            LEFT JOIN lista_centro_salud cs ON rs.centro_salud_id = cs.id
            LEFT JOIN lista_tipo_general tc ON rs.tipo_cita_id = tc.id
            LEFT JOIN lista_tipo_general tp ON rs.procedimiento_planificado_id = tp.id
            LEFT JOIN lista_tipo_general td ON rs.diagnostico_motivo_id = td.id
            LEFT JOIN tipo_operacion top ON rs.tipo_operacion_id = top.id
            LEFT JOIN lista_tipo_general s ON p.sexo_id = s.id
            WHERE 1=1
              AND NOT EXISTS (SELECT 1 FROM egreso_hospitalario eh WHERE eh.registro_solicitud_id = rs.id)
        `;

        const params = [];

        if (fecha_inicio) {
            query += ' AND DATE(COALESCE(rs.fecha_cita, rs.fecha_solicitud)) >= ?';
            params.push(fecha_inicio);
        }
        if (fecha_fin) {
            query += ' AND DATE(COALESCE(rs.fecha_cita, rs.fecha_solicitud)) <= ?';
            params.push(fecha_fin);
        }
        if (estado) {
            query += ' AND rs.estatus = ?';
            params.push(estado);
        }
        if (q) {
            const term = `%${q}%`;
            query += ` AND (
                p.numero_historia_clinica LIKE ? OR
                CONCAT_WS(' ', p.primer_nombre, p.segundo_nombre, p.primer_apellido, p.segundo_apellido) LIKE ? OR
                p.numero_documento LIKE ? OR
                p.cedula_madre_numero LIKE ? OR
                rs.diagnostico_motivo LIKE ? OR
                rs.dx_cardiologico_texto LIKE ? OR
                cs.descripcion LIKE ?
            )`;
            params.push(term, term, term, term, term, term, term);
        }

        query += ' ORDER BY COALESCE(rs.fecha_cita, rs.fecha_solicitud) DESC, rs.id DESC';

        const [rows] = await db.query(query, params);

        const data = rows.map((r) => {
            const modulos = [];
            if (Number(r.total_enfermedad_actual) > 0) modulos.push('Enfermedad actual');
            if (Number(r.total_antecedentes) > 0) modulos.push('Antecedentes');
            if (Number(r.total_examen_fisico) > 0) modulos.push('Examen físico');
            if (Number(r.total_radiografias) > 0) modulos.push('Radiografías');
            if (Number(r.total_cateterismos) > 0) modulos.push('Cateterismo');
            if (Number(r.total_cirugias) > 0) modulos.push('Cirugía CV');
            if (Number(r.total_laboratorios) > 0) modulos.push('Laboratorios');
            if (Number(r.total_evoluciones) > 0) modulos.push('Evolución diaria');
            if (Number(r.total_egresos) > 0) modulos.push('Egreso hospitalario');
            if (Number(r.total_cierres) > 0) modulos.push('Revisión y cierre');

            return {
                ...r,
                numero_historia_clinica: limpiarHistoria(r.numero_historia_clinica),
                edad_texto: formatearEdadCondicional(r),
                modulos_llenados: modulos,
                total_modulos_llenados: modulos.length
            };
        });

        res.json({
            status: 'success',
            total: data.length,
            data
        });
    } catch (error) {
        console.error('Error al consultar reporte de pacientes atendidos:', error);
        res.status(500).json({
            status: 'error',
            message: 'Error interno al consultar pacientes atendidos',
            error: error.message
        });
    }
};

/**
 * GET /api/reportes-consulta/pacientes-egresados
 * Listado de pacientes que poseen registro en la sección Egreso hospitalario
 */
const getPacientesEgresados = async (req, res) => {
    try {
        const { fecha_inicio, fecha_fin, q } = req.query;

        let query = `
            SELECT
                eh.id AS egreso_id,
                eh.registro_solicitud_id,
                eh.hospitalizacion_id,
                eh.discharge_id,
                eh.intent,
                eh.admission_date,
                eh.discharge_date,
                eh.discharge_time,
                eh.length_of_stay_days,
                eh.discharge_service,
                eh.discharge_physician_id,
                eh.discharge_summary_status,
                eh.hospital_course_outcome,
                eh.discharge_disposition,
                eh.discharge_diagnoses_json,
                eh.discharge_medications_json,
                eh.followups_json,
                eh.warning_signs_json,
                eh.pending_results_json,
                eh.finalized,
                eh.discharge_signed_by,
                eh.discharge_signed_at,
                eh.created_at AS egreso_created_at,
                rs.paciente_id,
                COALESCE(rs.fecha_cita, rs.fecha_solicitud) AS fecha_cita,
                TRIM(BOTH '\n' FROM TRIM(BOTH '\r' FROM TRIM(COALESCE(NULLIF(TRIM(rs.centro_origen_nombre), ''), cs.descripcion)))) AS centro_origen_nombre,
                COALESCE(NULLIF(TRIM(rs.diagnostico_motivo), ''), td.nombre, rs.dx_cardiologico_texto) AS diagnostico_motivo,
                rs.estatus AS solicitud_estatus,
                p.numero_historia_clinica,
                CONCAT_WS(' ', p.primer_nombre, p.segundo_nombre, p.primer_apellido, p.segundo_apellido) AS paciente_nombre_completo,
                p.primer_nombre,
                p.segundo_nombre,
                p.primer_apellido,
                p.segundo_apellido,
                p.fecha_nacimiento,
                p.edad_informada,
                p.unidad_edad_informada,
                p.prefijo_documento,
                p.numero_documento,
                p.cedula_madre_prefijo,
                p.cedula_madre_numero,
                p.estado_residencia,
                p.sexo,
                COALESCE(NULLIF(p.sexo, ''), s.nombre) AS sexo_nombre
            FROM egreso_hospitalario eh
            INNER JOIN registro_solicitud rs ON eh.registro_solicitud_id = rs.id
            INNER JOIN paciente p ON rs.paciente_id = p.id AND p.estatus = 1
            LEFT JOIN lista_centro_salud cs ON rs.centro_salud_id = cs.id
            LEFT JOIN lista_tipo_general td ON rs.diagnostico_motivo_id = td.id
            LEFT JOIN lista_tipo_general s ON p.sexo_id = s.id
            WHERE 1=1
        `;

        const params = [];

        if (fecha_inicio) {
            query += ' AND DATE(COALESCE(eh.discharge_date, eh.created_at)) >= ?';
            params.push(fecha_inicio);
        }
        if (fecha_fin) {
            query += ' AND DATE(COALESCE(eh.discharge_date, eh.created_at)) <= ?';
            params.push(fecha_fin);
        }
        if (q) {
            const term = `%${q}%`;
            query += ` AND (
                p.numero_historia_clinica LIKE ? OR
                CONCAT_WS(' ', p.primer_nombre, p.segundo_nombre, p.primer_apellido, p.segundo_apellido) LIKE ? OR
                p.numero_documento LIKE ? OR
                p.cedula_madre_numero LIKE ? OR
                eh.discharge_service LIKE ? OR
                eh.discharge_disposition LIKE ? OR
                eh.discharge_physician_id LIKE ? OR
                eh.hospitalizacion_id LIKE ?
            )`;
            params.push(term, term, term, term, term, term, term, term);
        }

        query += ' ORDER BY COALESCE(eh.discharge_date, DATE(eh.created_at)) DESC, eh.id DESC';

        const [rows] = await db.query(query, params);

        const data = rows.map((r) => {
            const diags = safeJsonParse(r.discharge_diagnoses_json, []);
            const meds = safeJsonParse(r.discharge_medications_json, []);
            const followups = safeJsonParse(r.followups_json, []);
            const principalDxObj = Array.isArray(diags) && diags.length > 0
                ? (diags.find((d) => String(d?.role || d?.diagnosis_role || d?.tipo || '').toLowerCase().includes('principal')) || diags[0])
                : null;
            const diagnosticoPrincipal = principalDxObj
                ? ([
                      principalDxObj.code || principalDxObj.codigo_cie10,
                      principalDxObj.diagnosis_id ||
                          principalDxObj.description ||
                          principalDxObj.diagnosis ||
                          principalDxObj.nombre ||
                          principalDxObj.texto
                  ]
                      .filter(Boolean)
                      .join(' - ') || r.diagnostico_motivo || 'NO REGISTRADO')
                : (r.diagnostico_motivo || 'NO REGISTRADO');

            return {
                ...r,
                finalized: Boolean(r.finalized),
                numero_historia_clinica: limpiarHistoria(r.numero_historia_clinica),
                edad_texto: formatearEdadCondicional(r),
                discharge_diagnoses: Array.isArray(diags) ? diags : [],
                discharge_medications: Array.isArray(meds) ? meds : [],
                followups: Array.isArray(followups) ? followups : [],
                diagnostico_egreso_principal: diagnosticoPrincipal,
                total_diagnosticos: Array.isArray(diags) ? diags.length : 0,
                total_medicamentos: Array.isArray(meds) ? meds.length : 0,
                total_citas_control: Array.isArray(followups) ? followups.length : 0
            };
        });

        res.json({
            status: 'success',
            total: data.length,
            data
        });
    } catch (error) {
        console.error('Error al consultar reporte de pacientes egresados:', error);
        res.status(500).json({
            status: 'error',
            message: 'Error interno al consultar pacientes egresados',
            error: error.message
        });
    }
};

/**
 * GET /api/reportes-consulta/expediente/:id
 * Expediente clínico completo y desempaquetado para generación de PDF integral de Consulta y Epicrisis
 */
const getExpedienteReporteConsulta = async (req, res) => {
    try {
        const { id } = req.params;
        const [solicitudes] = await db.query(
            `SELECT rs.*,
                    TRIM(BOTH '\n' FROM TRIM(BOTH '\r' FROM TRIM(COALESCE(NULLIF(TRIM(rs.centro_origen_nombre), ''), cs.descripcion)))) AS centro_origen_nombre,
                    cs.descripcion AS centro_salud_nombre,
                    tc.nombre AS tipo_cita_nombre,
                    COALESCE(tp.nombre, top.nombre) AS procedimiento_nombre,
                    COALESCE(NULLIF(TRIM(rs.diagnostico_motivo), ''), td.nombre, rs.dx_cardiologico_texto) AS diagnostico_motivo
             FROM registro_solicitud rs
             LEFT JOIN lista_centro_salud cs ON rs.centro_salud_id = cs.id
             LEFT JOIN lista_tipo_general tc ON rs.tipo_cita_id = tc.id
             LEFT JOIN lista_tipo_general tp ON rs.procedimiento_planificado_id = tp.id
             LEFT JOIN lista_tipo_general td ON rs.diagnostico_motivo_id = td.id
             LEFT JOIN tipo_operacion top ON rs.tipo_operacion_id = top.id
             WHERE rs.id = ?`,
            [id]
        );

        if (solicitudes.length === 0) {
            return res.status(404).json({ status: 'error', message: 'Solicitud clínica no encontrada' });
        }

        const solicitud = solicitudes[0];
        const pacienteId = solicitud.paciente_id;

        const [
            [pacientes],
            [contactos],
            [enfermedadActualRows],
            [antecedentesRows],
            [diagnosticosNoCv],
            [cirugiasNoCv],
            [medicamentos],
            [alergias],
            [familiaresRaw],
            [examenFisicoRows],
            [radiografiasRows],
            [cateterismosRows],
            [cirugiasRows],
            [laboratoriosRows],
            [evolucionesRows],
            [egresosRows],
            [cierres]
        ] = await Promise.all([
            db.query(
                `SELECT p.*, COALESCE(NULLIF(p.sexo, ''), s.nombre) AS sexo_nombre
                 FROM paciente p
                 LEFT JOIN lista_tipo_general s ON p.sexo_id = s.id
                 WHERE p.id = ?`,
                [pacienteId]
            ),
            db.query(
                `SELECT c.*, lp.nombre AS parentesco_nombre
                 FROM paciente_contacto_responsable c
                 LEFT JOIN lista_tipo_general lp ON c.parentesco_id = lp.id
                 WHERE c.paciente_id = ?
                 ORDER BY c.id ASC`,
                [pacienteId]
            ),
            db.query(
                `SELECT * FROM historia_enfermedad_actual
                 WHERE registro_solicitud_id = ? AND estatus = 1
                 ORDER BY id DESC LIMIT 1`,
                [id]
            ),
            db.query(
                `SELECT * FROM historia_antecedente
                 WHERE registro_solicitud_id = ?
                 ORDER BY id DESC LIMIT 1`,
                [id]
            ),
            db.query('SELECT * FROM historia_diagnostico_no_cardiovascular WHERE registro_solicitud_id = ? ORDER BY id ASC', [id]),
            db.query('SELECT * FROM historia_cirugia_no_cardiovascular WHERE registro_solicitud_id = ? ORDER BY id ASC', [id]),
            db.query('SELECT * FROM historia_medicamento_habitual WHERE registro_solicitud_id = ? ORDER BY id ASC', [id]),
            db.query('SELECT * FROM historia_alergia WHERE registro_solicitud_id = ? ORDER BY id ASC', [id]),
            db.query('SELECT * FROM historia_antecedente_familiar WHERE registro_solicitud_id = ? ORDER BY id ASC', [id]),
            db.query('SELECT * FROM historia_examen_fisico WHERE registro_solicitud_id = ? ORDER BY id DESC LIMIT 1', [id]),
            db.query('SELECT * FROM estudio_radiografia WHERE registro_solicitud_id = ? ORDER BY fecha_estudio DESC, id DESC', [id]),
            db.query('SELECT * FROM estudio_cateterismo WHERE registro_solicitud_id = ? ORDER BY fecha_procedimiento DESC, id DESC', [id]),
            db.query('SELECT * FROM procedimiento_quirurgico WHERE registro_solicitud_id = ? ORDER BY fecha_cirugia DESC, id DESC', [id]),
            db.query('SELECT * FROM laboratorio_estudio WHERE registro_solicitud_id = ? ORDER BY collection_datetime DESC, id DESC', [id]),
            db.query('SELECT * FROM evolucion_diaria WHERE registro_solicitud_id = ? ORDER BY hospital_day ASC, id ASC', [id]),
            db.query('SELECT * FROM egreso_hospitalario WHERE registro_solicitud_id = ? ORDER BY id DESC', [id]),
            db.query('SELECT * FROM expediente_cierre WHERE registro_solicitud_id = ? ORDER BY id DESC', [id])
        ]);

        // Adjuntar analitos/resultados a cada estudio de laboratorio
        let resultadosPorEstudio = {};
        if (laboratoriosRows.length > 0) {
            const estudioIds = laboratoriosRows.map((e) => e.id);
            const [resRows] = await db.query(
                'SELECT * FROM laboratorio_resultado WHERE laboratorio_estudio_id IN (?) ORDER BY orden ASC, id ASC',
                [estudioIds]
            );
            for (const r of resRows) {
                if (!resultadosPorEstudio[r.laboratorio_estudio_id]) {
                    resultadosPorEstudio[r.laboratorio_estudio_id] = [];
                }
                resultadosPorEstudio[r.laboratorio_estudio_id].push({
                    ...r,
                    critical_flag: Boolean(r.critical_flag),
                    result_validated: Boolean(r.result_validated)
                });
            }
        }

        const paciente = pacientes[0]
            ? {
                  ...pacientes[0],
                  numero_historia_clinica: limpiarHistoria(pacientes[0].numero_historia_clinica),
                  edad_texto: formatearEdadCondicional(pacientes[0]),
                  paciente_nombre_completo: [
                      pacientes[0].primer_nombre,
                      pacientes[0].segundo_nombre,
                      pacientes[0].primer_apellido,
                      pacientes[0].segundo_apellido
                  ]
                      .filter(Boolean)
                      .join(' '),
                  contactos
              }
            : null;

        const enfermedadActual = enfermedadActualRows[0]
            ? {
                  ...enfermedadActualRows[0],
                  sintomas_asociados: safeJsonParse(enfermedadActualRows[0].sintomas_asociados_json, [])
              }
            : null;

        const familiares_cv = familiaresRaw.map((f) => ({
            ...f,
            condiciones: safeJsonParse(f.condiciones_json, [])
        }));

        const laboratorios = laboratoriosRows.map((l) => ({
            ...l,
            finalized: Boolean(l.finalized),
            sample_quality: safeJsonParse(l.sample_quality_json, []),
            critical_admin_events: safeJsonParse(l.critical_admin_events_json, []),
            datos_completos: safeJsonParse(l.datos_completos_json, null),
            resultados: resultadosPorEstudio[l.id] || []
        }));

        res.json({
            status: 'success',
            data: {
                solicitud,
                paciente,
                enfermedadActual,
                antecedentes: {
                    antecedente: unpackAntecedente(antecedentesRows[0] || null),
                    diagnosticos_no_cv: diagnosticosNoCv,
                    cirugias_no_cv: cirugiasNoCv,
                    medicamentos,
                    alergias,
                    familiares_cv
                },
                examenFisico: unpackExamenFisico(examenFisicoRows[0] || null),
                radiografias: radiografiasRows.map(unpackRadiografia),
                cateterismos: cateterismosRows.map(unpackCateterismo),
                cirugias: cirugiasRows.map(unpackCirugia),
                laboratorios,
                evoluciones: evolucionesRows.map(unpackEvolucion),
                egresos: egresosRows.map(unpackEgreso),
                cierres
            }
        });
    } catch (error) {
        console.error('Error al obtener expediente de reporte de consulta:', error);
        res.status(500).json({
            status: 'error',
            message: 'Error interno al consultar expediente clínico para reporte',
            error: error.message
        });
    }
};

module.exports = {
    getPacientesAtendidos,
    getPacientesEgresados,
    getExpedienteReporteConsulta
};

// backend/controllers/precargaReferenciaController.js
const fs = require('fs');
const path = require('path');
const db = require('../config/db');
const { encrypt, decrypt } = require('../config/cryptoUtils');
const { upsertPacienteYRepresentante } = require('./precargaReferencia/pacienteUpsertService');
const { upsertSolicitudReferencia, updateCitaRedEnlace } = require('./precargaReferencia/solicitudReferenciaService');
const {
    replaceLaboratoriosReferencia,
    replaceEvaluacionesReferencia,
    syncDocumentosReferencia,
    registrarHistorialReferencia
} = require('./precargaReferencia/detallesReferenciaService');
const { asociarExamenesPendientesASolicitud } = require('./examenesRealizadosController');
const { formatearEdadCondicional } = require('../helpers/edadHelper');

const parseUserCentroIds = (centroSaludRaw) => {
    if (!centroSaludRaw) return [];
    if (Array.isArray(centroSaludRaw)) return centroSaludRaw.map(Number).filter(n => !isNaN(n));
    const str = String(centroSaludRaw).trim();
    if (!str) return [];
    if (str.startsWith('[')) {
        try {
            const arr = JSON.parse(str);
            return Array.isArray(arr) ? arr.map(Number).filter(n => !isNaN(n)) : [];
        } catch {
            return [];
        }
    }
    if (str.includes(',')) {
        return str.split(',').map(s => Number(s.trim())).filter(n => n > 0 && !isNaN(n));
    }
    const n = Number(str);
    return isNaN(n) ? [] : [n];
};

const formatDateYMD = (val) => {
    if (!val) return '';
    if (val instanceof Date) {
        if (isNaN(val.getTime())) return '';
        const y = val.getFullYear();
        const m = String(val.getMonth() + 1).padStart(2, '0');
        const d = String(val.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    const s = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const parsed = new Date(s);
    if (isNaN(parsed.getTime())) return '';
    return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
};

const parseTipoDocSalida = (rawTipo, numDoc, rawPrefijo = '') => {
    const t = String(rawTipo || '').trim();
    const low = t.toLowerCase();
    const prefNorm = String(rawPrefijo || '').trim().toUpperCase();
    const pref = prefNorm === 'E' ? 'E' : 'V';

    if (!t || low === 'no indicado') {
        return numDoc ? { tipo: 'Cédula', prefijo: pref } : { tipo: 'Sin documento', prefijo: 'V' };
    }
    if (low === 'cédula e' || low === 'cedula e' || low === 'e') return { tipo: 'Cédula', prefijo: 'E' };
    if (low === 'cédula v' || low === 'cedula v' || low === 'cédula' || low === 'cedula' || low === 'v') {
        return { tipo: 'Cédula', prefijo: pref };
    }
    if (low === 'no cédulado' || low === 'no cedulado' || low === 'no_posee') return { tipo: 'No Cédulado', prefijo: 'V' };
    if (low === 'pasaporte') return { tipo: 'Pasaporte', prefijo: 'V' };
    if (low === 'sin documento' || low.includes('acta')) return { tipo: 'Sin documento', prefijo: 'V' };
    return { tipo: t, prefijo: pref };
};

const parseNacionalidadesArray = (p) => {
    if (p.nacionalidades) {
        try {
            const arr = JSON.parse(p.nacionalidades);
            if (Array.isArray(arr) && arr.length > 0) return arr.filter(Boolean);
        } catch {}
    }
    if (p.nacionalidad) {
        if (String(p.nacionalidad).toLowerCase() === 'venezolana') return ['Venezuela'];
        if (String(p.nacionalidad).toLowerCase() === 'colombiana') return ['Colombia'];
        return [p.nacionalidad];
    }
    return ['Venezuela'];
};

const parseRepDocPrefijo = (rawTipoDoc, rawNumDoc, rawPrefijo = '') => {
    const p = String(rawPrefijo || '').trim().toUpperCase();
    if (p === 'E' || p === 'V') return p;
    const t = String(rawTipoDoc || '').trim().toUpperCase();
    if (t.endsWith(' E') || t === 'E') return 'E';
    const n = String(rawNumDoc || '').trim().toUpperCase();
    if (n.startsWith('E')) return 'E';
    return 'V';
};

const getCentrosUsuarioActualizados = async (user, executor = db) => {
    if (user?.id) {
        try {
            const [uRows] = await executor.query('SELECT centro_salud_id FROM users WHERE id = ? LIMIT 1', [user.id]);
            if (uRows.length > 0 && uRows[0].centro_salud_id !== undefined) {
                return parseUserCentroIds(uRows[0].centro_salud_id);
            }
        } catch (err) {
            console.warn('No se pudo refrescar centro_salud_id desde users:', err.message);
        }
    }
    return parseUserCentroIds(user?.centro_salud_id);
};

/**
 * GET /api/referencias/buscar-paciente
 * Busca un paciente existente por número de documento para precargar sus datos
 */
const buscarPacientePorDocumento = async (req, res) => {
    try {
        const { numero_documento, tipo_documento } = req.query;
        const docRaw = String(numero_documento || '').trim().toUpperCase();
        if (!docRaw) {
            return res.status(400).json({ status: 'error', message: 'Debe ingresar un número de documento para buscar.' });
        }

        const soloDigitos = docRaw.replace(/[^0-9]/g, '');
        const docAlfanum = docRaw.replace(/[^A-Z0-9]/g, '');
        const tipoFiltro = String(tipo_documento || '').trim();

        let query = `
            SELECT p.*
            FROM paciente p
            WHERE p.estatus = 1 AND (
                UPPER(TRIM(p.numero_documento)) = ?
                OR UPPER(REPLACE(REPLACE(TRIM(p.numero_documento), '-', ''), ' ', '')) = ?
                OR UPPER(TRIM(p.numero_historia_clinica)) = ?
        `;
        const params = [docRaw, docAlfanum, docRaw];

        if (soloDigitos && soloDigitos.length >= 4) {
            query += ` OR REPLACE(REPLACE(REPLACE(UPPER(TRIM(p.numero_documento)), 'V', ''), 'E', ''), '-', '') = ?`;
            params.push(soloDigitos);
        }

        if (tipoFiltro && !tipoFiltro.toLowerCase().includes('sin documento') && !tipoFiltro.toLowerCase().includes('no cédul')) {
            query += " ) ORDER BY (LOWER(TRIM(COALESCE(p.tipo_documento, ''))) LIKE LOWER(?)) DESC, p.id DESC LIMIT 1";
            params.push(`${tipoFiltro}%`);
        } else {
            query += ' ) ORDER BY p.id DESC LIMIT 1';
        }

        const [rows] = await db.query(query, params);
        if (rows.length === 0) {
            return res.json({
                status: 'success',
                encontrado: false,
                data: null
            });
        }

        const p = rows[0];
        const esCentroRef = Number(req.usuario?.rol_id) === 6;

        let rep = {
            primer_nombre: p.contacto_primer_nombre,
            segundo_nombre: p.contacto_segundo_nombre,
            primer_apellido: p.contacto_primer_apellido,
            segundo_apellido: p.contacto_segundo_apellido,
            nombres: p.contacto_nombres,
            apellidos: p.contacto_apellidos,
            nacionalidad: p.contacto_nacionalidad,
            parentesco: p.contacto_parentesco,
            parentesco_otro: p.contacto_parentesco_otro,
            tipo_documento: p.contacto_tipo_documento,
            prefijo_documento: p.contacto_prefijo_documento,
            numero_documento: p.contacto_numero_documento,
            telefono_principal: p.contacto_telefono_principal,
            telefono_secundario: p.contacto_telefono_secundario,
            telefono_adicional: p.contacto_telefono_adicional,
            correo_electronico: p.contacto_correo_electronico
        };

        if (!rep.primer_nombre && !rep.nombres && !rep.telefono_principal) {
            const [repRows] = await db.query(
                'SELECT * FROM paciente_contacto_responsable WHERE paciente_id = ? AND estatus = 1 ORDER BY id ASC LIMIT 1',
                [p.id]
            );
            if (repRows.length > 0) {
                rep = repRows[0];
            }
        }

        const repNomSplit = (!rep.primer_nombre && rep.nombres)
            ? (() => {
                const pts = String(rep.nombres).trim().replace(/\s+/g, ' ').split(' ');
                return { p1: pts[0] || '', p2: pts.slice(1).join(' ') };
            })()
            : { p1: rep.primer_nombre || '', p2: rep.segundo_nombre || '' };
        const repApeSplit = (!rep.primer_apellido && rep.apellidos)
            ? (() => {
                const pts = String(rep.apellidos).trim().replace(/\s+/g, ' ').split(' ');
                return { a1: pts[0] || '', a2: pts.slice(1).join(' ') };
            })()
            : { a1: rep.primer_apellido || '', a2: rep.segundo_apellido || '' };

        const nacionalidadesArr = parseNacionalidadesArray(p);
        const { tipo: tipoDocResuelto, prefijo: docPrefijo } = parseTipoDocSalida(p.tipo_documento, p.numero_documento, p.prefijo_documento);

        let sexoResuelto = p.sexo || '';
        if (!sexoResuelto && Number(p.sexo_id) === 13) sexoResuelto = 'Masculino';
        if (!sexoResuelto && Number(p.sexo_id) === 14) sexoResuelto = 'Femenino';

        const repPrefijo = parseRepDocPrefijo(rep.tipo_documento, rep.numero_documento, rep.prefijo_documento || p.contacto_prefijo_documento);
        const repDocDigits = rep.numero_documento ? String(rep.numero_documento).replace(/\D/g, '') : '';

        res.json({
            status: 'success',
            encontrado: true,
            data: {
                paciente_id: p.id,
                numero_historia_clinica: esCentroRef ? null : p.numero_historia_clinica,
                paciente_primer_nombre: p.primer_nombre || '',
                paciente_segundo_nombre: p.segundo_nombre || '',
                paciente_primer_apellido: p.primer_apellido || '',
                paciente_segundo_apellido: p.segundo_apellido || '',
                paciente_nombres: [p.primer_nombre, p.segundo_nombre].filter(Boolean).join(' '),
                paciente_apellidos: [p.primer_apellido, p.segundo_apellido].filter(Boolean).join(' '),
                paciente_tipo_documento: tipoDocResuelto,
                paciente_doc_prefijo: docPrefijo,
                paciente_num_documento: p.numero_documento || docRaw,
                paciente_fecha_nacimiento: formatDateYMD(p.fecha_nacimiento),
                paciente_sexo_registrado: sexoResuelto,
                paciente_nacionalidad: nacionalidadesArr[0] || 'Venezuela',
                paciente_nacionalidades: nacionalidadesArr,
                pais_nacimiento: p.pais_nacimiento || 'Venezuela',
                estado_nacimiento_id: p.estado_nacimiento_id || null,
                estado_nacimiento: p.estado_nacimiento || '',
                ciudad_nacimiento_id: p.ciudad_nacimiento_id || null,
                ciudad_nacimiento: p.ciudad_nacimiento || '',
                municipio_nacimiento_id: p.municipio_nacimiento_id || null,
                municipio_nacimiento: p.municipio_nacimiento || '',
                parroquia_nacimiento_id: p.parroquia_nacimiento_id || null,
                parroquia_nacimiento: p.parroquia_nacimiento || '',
                lugar_nacimiento_otro: p.lugar_nacimiento_otro || '',
                domicilio_estado: p.estado_residencia || '',
                domicilio_municipio: p.municipio_residencia || '',
                domicilio_direccion: p.direccion_completa || '',
                representante_primer_nombre: repNomSplit.p1,
                representante_segundo_nombre: repNomSplit.p2,
                representante_primer_apellido: repApeSplit.a1,
                representante_segundo_apellido: repApeSplit.a2,
                representante_nombres: [repNomSplit.p1, repNomSplit.p2].filter(Boolean).join(' ') || rep.nombres || '',
                representante_apellidos: [repApeSplit.a1, repApeSplit.a2].filter(Boolean).join(' ') || rep.apellidos || '',
                representante_nacionalidad: rep.nacionalidad || 'Venezuela',
                representante_parentesco: rep.parentesco || '',
                representante_parentesco_otro: rep.parentesco_otro || '',
                representante_doc_prefijo: repPrefijo,
                representante_doc_numero: repDocDigits,
                representante_movil: rep.telefono_principal || '',
                representante_telefono: rep.telefono_secundario || '',
                representante_telefono_adicional: rep.telefono_adicional || '',
                representante_email: rep.correo_electronico || ''
            }
        });
    } catch (error) {
        console.error('Error en buscarPacientePorDocumento:', error);
        res.status(500).json({ status: 'error', message: 'Error al buscar paciente por documento', error: error.message });
    }
};

/**
 * GET /api/referencias/catalogos
 * Catálogos específicos + configuración de médico remitente del usuario actual
 */
const getCatalogosPrecarga = async (req, res) => {
    try {
        const tiposRequeridos = [
            'prioridad_referencia',
            'certeza_diagnostica',
            'estado_clinico_referido',
            'tipo_documento_referencia',
            'sexo_referencia',
            'nacionalidad_referencia',
            'parentesco_referencia',
            'especialidad_remitente',
            'unidad_laboratorio_referencia',
            'estado_laboratorio_referencia',
            'estado_evaluacion_referencia',
            'prueba_laboratorio_referencia',
            'evaluacion_referencia',
            'tipo_cita',
            'tipo_procedimiento',
            'diagnostico_motivo_cita'
        ];

        const [rows] = await db.query(
            `SELECT id, tipo, nombre, orden 
             FROM lista_tipo_general 
             WHERE estatus = 1 AND tipo IN (?) 
             ORDER BY tipo ASC, orden ASC, id ASC`,
            [tiposRequeridos]
        );

        const agrupados = rows.reduce((acc, row) => {
            if (!acc[row.tipo]) acc[row.tipo] = [];
            acc[row.tipo].push({ id: row.id, nombre: row.nombre, orden: row.orden });
            return acc;
        }, {});

        const [centros] = await db.query(
            'SELECT id, descripcion AS nombre, descripcion FROM lista_centro_salud WHERE estatus = 1 ORDER BY id ASC'
        );

        const [estados] = await db.query(
            'SELECT id_estado AS id, estado AS nombre, estado FROM estados ORDER BY estado ASC'
        );

        let usuarioConfig = null;
        if (req.usuario?.id) {
            const [uRows] = await db.query(
                `SELECT id, usuario, nombres, medico_nombre, cedula, especialidad, especialidad_otra, registro_mms, registro_cm, centro_salud_id
                 FROM users WHERE id = ? LIMIT 1`,
                [req.usuario.id]
            );
            if (uRows.length > 0) usuarioConfig = uRows[0];
        }

        res.json({
            status: 'success',
            catalogos: agrupados,
            centros_salud: centros,
            estados,
            usuario_config: usuarioConfig
        });
    } catch (error) {
        console.error('Error al cargar catálogos de precarga:', error);
        res.status(500).json({ status: 'error', message: 'Error al cargar catálogos de precarga', error: error.message });
    }
};

/**
 * GET /api/referencias/precarga
 * Histórico de pacientes referidos
 */
const listarHistoricoReferencias = async (req, res) => {
    try {
        const {
            tipo_vista,
            estado_referencia,
            prioridad_solicitada,
            centro_salud_id,
            fecha_consulta,
            fecha_inicio,
            fecha_fin,
            fecha_desde,
            fecha_hasta,
            q
        } = req.query;
        const user = req.usuario || {};
        const rolId = Number(user.rol_id);
        const esCentroRef = rolId === 6;
        const ocultarHcil = rolId === 6 || rolId === 2;

        let query = `
            SELECT 
                rs.id AS registro_solicitud_id,
                rs.correlativo_centro,
                rs.paciente_id,
                rs.centro_salud_id,
                TRIM(BOTH '\n' FROM TRIM(BOTH '\r' FROM TRIM(COALESCE(NULLIF(TRIM(rs.centro_origen_nombre), ''), cs.descripcion)))) AS centro_origen_nombre,
                rs.fecha_solicitud,
                COALESCE(rs.fecha_referencia, rs.fecha_solicitud) AS fecha_referencia,
                DATE_FORMAT(rs.fecha_cita, '%Y-%m-%d') AS fecha_cita,
                tc.nombre AS tipo_cita_nombre,
                tp.nombre AS procedimiento_planificado_nombre,
                COALESCE(NULLIF(rs.diagnostico_motivo, ''), td.nombre) AS diagnostico_motivo,
                COALESCE(rs.prioridad_solicitada, 'Rutinaria') AS prioridad_solicitada,
                rs.estatus,
                COALESCE(rs.estado_referencia, IF(rs.estatus = 'Borrador', 'Borrador', 'Enviada')) AS estado_referencia,
                rs.fecha_envio_referencia,
                rs.paciente_edad_referencia,
                COALESCE(NULLIF(rs.dx_cardiologico_texto, ''), rs.diagnostico_motivo) AS dx_cardiologico_texto,
                rs.dx_cardiologico_certeza,
                rs.estado_clinico_actual,
                rs.motivo_referencia,
                rs.medico_nombre_completo,
                rs.completitud_porcentaje,
                rs.usuario_referencia_id,
                rs.fecha_creacion,
                rs.fecha_actualizacion,
                ${ocultarHcil ? 'NULL' : 'p.numero_historia_clinica'} AS numero_historia_clinica,
                p.primer_nombre,
                p.segundo_nombre,
                p.primer_apellido,
                p.segundo_apellido,
                CONCAT_WS(' ', p.primer_nombre, p.segundo_nombre, p.primer_apellido, p.segundo_apellido) AS paciente_nombre_completo,
                p.tipo_documento,
                p.prefijo_documento,
                p.numero_documento,
                p.fecha_nacimiento,
                p.tipo_documento AS paciente_tipo_documento,
                p.prefijo_documento AS paciente_doc_prefijo,
                p.numero_documento AS paciente_num_documento,
                p.fecha_nacimiento AS paciente_fecha_nacimiento,
                p.edad_informada,
                p.unidad_edad_informada,
                p.sexo AS paciente_sexo_registrado,
                p.estado_residencia AS domicilio_estado,
                p.contacto_primer_nombre AS representante_primer_nombre,
                p.contacto_segundo_nombre AS representante_segundo_nombre,
                p.contacto_primer_apellido AS representante_primer_apellido,
                p.contacto_segundo_apellido AS representante_segundo_apellido,
                COALESCE(NULLIF(CONCAT_WS(' ', p.contacto_primer_nombre, p.contacto_segundo_nombre), ''), p.contacto_nombres) AS representante_nombres,
                COALESCE(NULLIF(CONCAT_WS(' ', p.contacto_primer_apellido, p.contacto_segundo_apellido), ''), p.contacto_apellidos) AS representante_apellidos,
                p.contacto_telefono_principal AS representante_movil,
                (SELECT COUNT(*) FROM laboratorios l WHERE l.registro_solicitud_id = rs.id AND l.estatus = 1) AS total_laboratorios,
                (SELECT COUNT(*) FROM referencia_evaluacion re WHERE re.registro_solicitud_id = rs.id AND UPPER(re.estado) IN ('SÍ', 'SI') AND re.estatus = 1) AS total_evaluaciones_si
            FROM registro_solicitud rs
            JOIN paciente p ON rs.paciente_id = p.id
            LEFT JOIN lista_centro_salud cs ON rs.centro_salud_id = cs.id
            LEFT JOIN lista_tipo_general tc ON rs.tipo_cita_id = tc.id
            LEFT JOIN lista_tipo_general tp ON rs.procedimiento_planificado_id = tp.id
            LEFT JOIN lista_tipo_general td ON rs.diagnostico_motivo_id = td.id
            WHERE (rs.fecha_referencia IS NOT NULL OR rs.estado_referencia IS NOT NULL OR rs.usuario_referencia_id IS NOT NULL)
        `;

        const params = [];

        if (rolId === 6) {
            const centrosUsuario = await getCentrosUsuarioActualizados(user);
            if (centrosUsuario.length > 0) {
                query += ' AND (rs.usuario_referencia_id = ? OR rs.audit_usu_id = ? OR rs.centro_salud_id IN (?))';
                params.push(Number(user.id), String(user.id), centrosUsuario);
            } else {
                query += ' AND (rs.usuario_referencia_id = ? OR rs.audit_usu_id = ?)';
                params.push(Number(user.id), String(user.id));
            }
        } else if (rolId === 2) {
            const centrosUsuario = await getCentrosUsuarioActualizados(user);
            if (centrosUsuario.length > 0) {
                query += ' AND rs.centro_salud_id IN (?)';
                params.push(centrosUsuario);
            } else {
                query += ' AND 1 = 0';
            }
        } else if (centro_salud_id) {
            query += ' AND rs.centro_salud_id = ?';
            params.push(Number(centro_salud_id));
        }

        if (tipo_vista) {
            const vistaNorm = String(tipo_vista).trim().toLowerCase();
            if (vistaNorm === 'referidos') {
                query += ' AND rs.fecha_cita IS NULL';
            } else if (vistaNorm === 'citados') {
                query += ' AND rs.fecha_cita IS NOT NULL';
            }
        }

        if (estado_referencia) {
            query += " AND UPPER(COALESCE(rs.estado_referencia, IF(rs.estatus = 'Borrador', 'Borrador', 'Enviada'))) = UPPER(?)";
            params.push(estado_referencia);
        }

        if (prioridad_solicitada) {
            query += ' AND UPPER(rs.prioridad_solicitada) = UPPER(?)';
            params.push(prioridad_solicitada);
        }

        const isYmd = (val) => val && /^\d{4}-\d{2}-\d{2}$/.test(String(val).trim());
        const fechaInicioFiltro = isYmd(fecha_inicio)
            ? String(fecha_inicio).trim()
            : (isYmd(fecha_desde) ? String(fecha_desde).trim() : null);
        const fechaFinFiltro = isYmd(fecha_fin)
            ? String(fecha_fin).trim()
            : (isYmd(fecha_hasta) ? String(fecha_hasta).trim() : null);

        if (isYmd(fecha_consulta)) {
            query += ' AND DATE(rs.fecha_cita) = ?';
            params.push(String(fecha_consulta).trim());
        } else {
            if (fechaInicioFiltro) {
                query += ' AND DATE(COALESCE(rs.fecha_cita, rs.fecha_referencia, rs.fecha_solicitud)) >= ?';
                params.push(fechaInicioFiltro);
            }
            if (fechaFinFiltro) {
                query += ' AND DATE(COALESCE(rs.fecha_cita, rs.fecha_referencia, rs.fecha_solicitud)) <= ?';
                params.push(fechaFinFiltro);
            }
        }

        if (q && String(q).trim() !== '') {
            const term = `%${String(q).trim()}%`;
            query += ` AND (
                p.primer_nombre LIKE ? OR
                p.primer_apellido LIKE ? OR
                CONCAT_WS(' ', p.primer_nombre, p.segundo_nombre, p.primer_apellido, p.segundo_apellido) LIKE ? OR
                p.numero_documento LIKE ? OR
                ${ocultarHcil ? '0 = 1' : 'p.numero_historia_clinica LIKE ?'} OR
                rs.dx_cardiologico_texto LIKE ? OR
                rs.motivo_referencia LIKE ? OR
                COALESCE(rs.centro_origen_nombre, cs.descripcion) LIKE ?
            )`;
            if (ocultarHcil) {
                params.push(term, term, term, term, term, term, term);
            } else {
                params.push(term, term, term, term, term, term, term, term);
            }
        }

        query += ' ORDER BY rs.id DESC';

        const [rows] = await db.query(query, params);
        const enriched = rows.map((r) => {
            const edadCalc = formatearEdadCondicional({
                fecha_nacimiento: r.fecha_nacimiento || r.paciente_fecha_nacimiento,
                edad_informada: r.edad_informada,
                unidad_edad_informada: r.unidad_edad_informada,
                paciente_edad_referencia: r.paciente_edad_referencia
            });
            return {
                ...r,
                edad_calculada: edadCalc || 'N/D',
                paciente_edad_referencia: edadCalc || r.paciente_edad_referencia || ''
            };
        });
        res.json({
            status: 'success',
            total: enriched.length,
            data: enriched
        });
    } catch (error) {
        console.error('Error al listar histórico de referencias:', error);
        res.status(500).json({ status: 'error', message: 'Error al consultar histórico de referencias', error: error.message });
    }
};

/**
 * GET /api/referencias/precarga/:id
 */
const getReferenciaPorId = async (req, res) => {
    try {
        const { id } = req.params;
        const [solRows] = await db.query(
            `SELECT rs.*,
                    COALESCE(NULLIF(rs.centro_origen_nombre, ''), cs.descripcion) AS centro_origen_nombre_resuelto,
                    p.numero_historia_clinica,
                    p.tipo_documento,
                    p.prefijo_documento,
                    p.numero_documento,
                    p.primer_nombre,
                    p.segundo_nombre,
                    p.primer_apellido,
                    p.segundo_apellido,
                    p.fecha_nacimiento,
                    p.sexo_id,
                    p.sexo,
                    p.nacionalidad,
                    p.nacionalidades,
                    p.pais_nacimiento,
                    p.estado_nacimiento_id,
                    p.estado_nacimiento,
                    p.ciudad_nacimiento_id,
                    p.ciudad_nacimiento,
                    p.municipio_nacimiento_id,
                    p.municipio_nacimiento,
                    p.parroquia_nacimiento_id,
                    p.parroquia_nacimiento,
                    p.lugar_nacimiento_otro,
                    p.estado_residencia,
                    p.municipio_residencia,
                    p.parroquia_residencia,
                    p.direccion_completa,
                    p.contacto_primer_nombre,
                    p.contacto_segundo_nombre,
                    p.contacto_primer_apellido,
                    p.contacto_segundo_apellido,
                    p.contacto_nombres,
                    p.contacto_apellidos,
                    p.contacto_nacionalidad,
                    p.contacto_parentesco,
                    p.contacto_parentesco_otro,
                    p.contacto_tipo_documento,
                    p.contacto_prefijo_documento,
                    p.contacto_numero_documento,
                    p.contacto_telefono_principal,
                    p.contacto_telefono_secundario,
                    p.contacto_telefono_adicional,
                    p.contacto_correo_electronico,
                    tc.nombre AS tipo_cita_nombre,
                    tp.nombre AS procedimiento_planificado_nombre,
                    td.nombre AS diagnostico_motivo_nombre
             FROM registro_solicitud rs
             JOIN paciente p ON rs.paciente_id = p.id
             LEFT JOIN lista_centro_salud cs ON rs.centro_salud_id = cs.id
             LEFT JOIN lista_tipo_general tc ON rs.tipo_cita_id = tc.id
             LEFT JOIN lista_tipo_general tp ON rs.procedimiento_planificado_id = tp.id
             LEFT JOIN lista_tipo_general td ON rs.diagnostico_motivo_id = td.id
             WHERE rs.id = ? LIMIT 1`,
            [id]
        );

        if (solRows.length === 0) {
            return res.status(404).json({ status: 'error', message: 'Precarga de referencia no encontrada' });
        }

        const r = solRows[0];
        const user = req.usuario || {};
        const rolId = Number(user.rol_id);
        const esCentroRef = rolId === 6;

        if (rolId === 6) {
            const centrosUsuario = await getCentrosUsuarioActualizados(user);
            const esPropio = Number(r.usuario_referencia_id) === Number(user.id) ||
                             String(r.audit_usu_id) === String(user.id) ||
                             centrosUsuario.includes(Number(r.centro_salud_id));
            if (!esPropio) {
                return res.status(403).json({ status: 'error', message: 'No tiene permiso para acceder a esta referencia.' });
            }
        } else if (rolId === 2) {
            const centrosUsuario = await getCentrosUsuarioActualizados(user);
            if (centrosUsuario.length === 0 || !centrosUsuario.includes(Number(r.centro_salud_id))) {
                return res.status(403).json({ status: 'error', message: 'Solo puede acceder a referencias registradas en su centro de salud.' });
            }
        }

        let rep = {
            primer_nombre: r.contacto_primer_nombre,
            segundo_nombre: r.contacto_segundo_nombre,
            primer_apellido: r.contacto_primer_apellido,
            segundo_apellido: r.contacto_segundo_apellido,
            nombres: r.contacto_nombres,
            apellidos: r.contacto_apellidos,
            nacionalidad: r.contacto_nacionalidad,
            parentesco: r.contacto_parentesco,
            parentesco_otro: r.contacto_parentesco_otro,
            tipo_documento: r.contacto_tipo_documento,
            prefijo_documento: r.contacto_prefijo_documento,
            numero_documento: r.contacto_numero_documento,
            telefono_principal: r.contacto_telefono_principal,
            telefono_secundario: r.contacto_telefono_secundario,
            telefono_adicional: r.contacto_telefono_adicional,
            correo_electronico: r.contacto_correo_electronico
        };

        if (!rep.primer_nombre && !rep.nombres && !rep.telefono_principal) {
            const [repRows] = await db.query(
                'SELECT * FROM paciente_contacto_responsable WHERE paciente_id = ? AND estatus = 1 ORDER BY id ASC LIMIT 1',
                [r.paciente_id]
            );
            if (repRows.length > 0) {
                rep = repRows[0];
            }
        }

        const repNomSplit = (!rep.primer_nombre && rep.nombres)
            ? (() => {
                const pts = String(rep.nombres).trim().replace(/\s+/g, ' ').split(' ');
                return { p1: pts[0] || '', p2: pts.slice(1).join(' ') };
            })()
            : { p1: rep.primer_nombre || '', p2: rep.segundo_nombre || '' };
        const repApeSplit = (!rep.primer_apellido && rep.apellidos)
            ? (() => {
                const pts = String(rep.apellidos).trim().replace(/\s+/g, ' ').split(' ');
                return { a1: pts[0] || '', a2: pts.slice(1).join(' ') };
            })()
            : { a1: rep.primer_apellido || '', a2: rep.segundo_apellido || '' };

        const [laboratorios] = await db.query(
            'SELECT id, prueba, resultado, unidad, estado, DATE_FORMAT(fecha, "%Y-%m-%d") AS fecha FROM laboratorios WHERE registro_solicitud_id = ? AND estatus = 1 ORDER BY orden ASC, id ASC',
            [id]
        );

        const [evaluaciones] = await db.query(
            'SELECT id, tipo, estado, DATE_FORMAT(fecha, "%Y-%m-%d") AS fecha, resumen FROM referencia_evaluacion WHERE registro_solicitud_id = ? AND estatus = 1 ORDER BY orden ASC, id ASC',
            [id]
        );

        const [examenesArchivos] = await db.query(
            `SELECT *, ruta_archivo AS url
             FROM examenes_realizados
             WHERE paciente_id = ?
               AND (registro_solicitud_id = ? OR registro_solicitud_id IS NULL)
               AND estatus = 1
             ORDER BY id DESC`,
            [r.paciente_id, id]
        );

        const [documentos] = await db.query(
            'SELECT id, nombre_original, nombre_archivo, COALESCE(tipo_mime, mime_type) AS mime_type, tipo_mime, tamano_bytes, descripcion, fecha_creacion FROM referencia_documento WHERE registro_solicitud_id = ? AND estatus = 1 ORDER BY id ASC',
            [id]
        );

        const [cirugias] = await db.query(
            'SELECT id, cirugia_paliativa_estado, tipo_cirugia, DATE_FORMAT(fecha_cirugia, "%Y-%m-%d") AS fecha_cirugia FROM referencia_cirugia_previa WHERE registro_solicitud_id = ? AND estatus = 1 LIMIT 1',
            [id]
        );

        const [historial] = await db.query(
            'SELECT id, accion, estado_anterior, estado_nuevo, fecha_creacion, audit_usu_id FROM referencia_historial WHERE registro_solicitud_id = ? ORDER BY id DESC',
            [id]
        );

        const pacienteNombres = [r.primer_nombre, r.segundo_nombre].filter(Boolean).join(' ');
        const pacienteApellidos = [r.primer_apellido, r.segundo_apellido].filter(Boolean).join(' ');
        const nacionalidadesArr = parseNacionalidadesArray(r);
        const { tipo: tipoDocResuelto, prefijo: docPrefijo } = parseTipoDocSalida(r.tipo_documento, r.numero_documento, r.prefijo_documento);

        let sexoResuelto = r.sexo || '';
        if (!sexoResuelto && Number(r.sexo_id) === 13) sexoResuelto = 'Masculino';
        if (!sexoResuelto && Number(r.sexo_id) === 14) sexoResuelto = 'Femenino';

        const repPrefijo = parseRepDocPrefijo(rep.tipo_documento, rep.numero_documento, rep.prefijo_documento || r.contacto_prefijo_documento);
        const repDocDigits = rep.numero_documento ? String(rep.numero_documento).replace(/\D/g, '') : '';

        res.json({
            status: 'success',
            data: {
                registro_solicitud_id: r.id,
                correlativo_centro: r.correlativo_centro || null,
                paciente_id: r.paciente_id,
                numero_historia_clinica: esCentroRef ? null : r.numero_historia_clinica,
                centro_salud_id: r.centro_salud_id,
                centro_origen_nombre: r.centro_origen_nombre_resuelto || '',
                fecha_referencia: formatDateYMD(r.fecha_referencia) || formatDateYMD(r.fecha_solicitud),
                prioridad_solicitada: r.prioridad_solicitada || 'Rutinaria',
                estado_referencia: r.estado_referencia || 'Borrador',
                estatus: r.estatus,
                fecha_envio_referencia: r.fecha_envio_referencia,
                paciente_edad_referencia: r.paciente_edad_referencia || '',
                completitud_porcentaje: r.completitud_porcentaje || 0,

                // Datos del paciente
                paciente_primer_nombre: r.primer_nombre || '',
                paciente_segundo_nombre: r.segundo_nombre || '',
                paciente_primer_apellido: r.primer_apellido || '',
                paciente_segundo_apellido: r.segundo_apellido || '',
                paciente_nombres: pacienteNombres,
                paciente_apellidos: pacienteApellidos,
                paciente_tipo_documento: tipoDocResuelto,
                paciente_doc_prefijo: docPrefijo,
                paciente_num_documento: r.numero_documento || '',
                paciente_fecha_nacimiento: formatDateYMD(r.fecha_nacimiento),
                paciente_sexo_registrado: sexoResuelto,
                paciente_nacionalidad: nacionalidadesArr[0] || 'Venezuela',
                paciente_nacionalidades: nacionalidadesArr,
                pais_nacimiento: r.pais_nacimiento || 'Venezuela',
                estado_nacimiento_id: r.estado_nacimiento_id || null,
                estado_nacimiento: r.estado_nacimiento || '',
                ciudad_nacimiento_id: r.ciudad_nacimiento_id || null,
                ciudad_nacimiento: r.ciudad_nacimiento || '',
                municipio_nacimiento_id: r.municipio_nacimiento_id || null,
                municipio_nacimiento: r.municipio_nacimiento || '',
                parroquia_nacimiento_id: r.parroquia_nacimiento_id || null,
                parroquia_nacimiento: r.parroquia_nacimiento || '',
                lugar_nacimiento_otro: r.lugar_nacimiento_otro || '',
                domicilio_estado: r.estado_residencia || '',
                domicilio_municipio: r.municipio_residencia || '',
                domicilio_parroquia: r.parroquia_residencia || '',
                domicilio_direccion: r.direccion_completa || '',

                // Datos del representante
                representante_primer_nombre: repNomSplit.p1,
                representante_segundo_nombre: repNomSplit.p2,
                representante_primer_apellido: repApeSplit.a1,
                representante_segundo_apellido: repApeSplit.a2,
                representante_nombres: [repNomSplit.p1, repNomSplit.p2].filter(Boolean).join(' ') || rep.nombres || '',
                representante_apellidos: [repApeSplit.a1, repApeSplit.a2].filter(Boolean).join(' ') || rep.apellidos || '',
                representante_nacionalidad: rep.nacionalidad || 'Venezuela',
                representante_parentesco: rep.parentesco || '',
                representante_parentesco_otro: rep.parentesco_otro || '',
                representante_doc_prefijo: repPrefijo,
                representante_doc_numero: repDocDigits,
                representante_movil: rep.telefono_principal || '',
                representante_telefono: rep.telefono_secundario || '',
                representante_telefono_adicional: rep.telefono_adicional || '',
                representante_email: rep.correo_electronico || '',

                // Datos clínicos de referencia
                dx_cardiologico_texto: r.dx_cardiologico_texto || r.diagnostico_motivo || '',
                dx_cardiologico_certeza: r.dx_cardiologico_certeza || 'Presuntivo',
                estado_clinico_actual: r.estado_clinico_actual || 'Estable',
                motivo_referencia: r.motivo_referencia || '',
                dx_asociado_texto: r.dx_asociado_texto || '',
                sugerencia_referencia: r.sugerencia_referencia || '',
                tratamiento_medico_texto: r.tratamiento_medico_texto || '',
                saturacion_o2: r.saturacion_o2 !== null && r.saturacion_o2 !== undefined ? Number(r.saturacion_o2) : '',
                cirugia_paliativa_estado: cirugias[0]?.cirugia_paliativa_estado || r.cirugia_paliativa_estado || 'Desconocido',
                cirugia_paliativa_tipo: cirugias[0]?.tipo_cirugia || r.cirugia_paliativa_tipo || '',
                cirugia_paliativa_fecha: cirugias[0]?.fecha_cirugia || formatDateYMD(r.cirugia_paliativa_fecha),

                // Datos de cita (Red de Enlace - rol_id = 2)
                fecha_cita: formatDateYMD(r.fecha_cita),
                tipo_cita_id: r.tipo_cita_id ? Number(r.tipo_cita_id) : '',
                tipo_cita_nombre: r.tipo_cita_nombre || '',
                procedimiento_planificado_id: r.procedimiento_planificado_id ? Number(r.procedimiento_planificado_id) : '',
                procedimiento_planificado_nombre: r.procedimiento_planificado_nombre || '',
                diagnostico_motivo_id: r.diagnostico_motivo_id ? Number(r.diagnostico_motivo_id) : '',
                diagnostico_motivo: r.diagnostico_motivo || r.diagnostico_motivo_nombre || r.dx_cardiologico_texto || '',
                diagnostico_motivo_nombre: r.diagnostico_motivo_nombre || '',

                // Médico remitente
                medico_nombre_completo: r.medico_nombre_completo || '',
                medico_documento: r.medico_documento || '',
                medico_especialidad: r.medico_especialidad || '',
                medico_especialidad_otra: r.medico_especialidad_otra || '',
                medico_mms: r.medico_mms || '',
                medico_cm: r.medico_cm || '',

                // Detalles múltiples
                laboratorios,
                evaluaciones,
                examenes_archivos: examenesArchivos,
                documentos,
                cirugia_previa: cirugias[0] || null,
                historial: esCentroRef ? [] : historial
            }
        });
    } catch (error) {
        console.error('Error al consultar precarga de referencia:', error);
        res.status(500).json({ status: 'error', message: 'Error al consultar precarga de referencia', error: error.message });
    }
};

/**
 * POST /api/referencias/precarga
 */
const crearPrecargaReferencia = async (req, res) => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        const audit = req.audit || { audit_usu_id: '1', audit_ip: '127.0.0.1', audit_dep_id: '1' };
        const user = req.usuario || {};
        const body = req.body || {};

        if (Number(user.rol_id) === 6) {
            const centrosUsuario = await getCentrosUsuarioActualizados(user, connection);
            if (centrosUsuario.length > 0) {
                if (body.centro_salud_id && !centrosUsuario.includes(Number(body.centro_salud_id))) {
                    await connection.rollback();
                    return res.status(403).json({
                        status: 'error',
                        message: 'No tiene permiso para registrar referencias en un centro distinto al asignado.'
                    });
                }
                if (!body.centro_salud_id) {
                    body.centro_salud_id = centrosUsuario[0];
                }
            }
        }

        // Centro de Referencia siempre puede editar datos de paciente sin bloqueo
        const { paciente_id, numero_historia_clinica, creado: pacienteCreado } = await upsertPacienteYRepresentante(
            connection,
            body,
            audit,
            { allowIdentityUpdate: true }
        );

        const { registro_solicitud_id, correlativo_centro, estado_referencia } = await upsertSolicitudReferencia(
            connection,
            paciente_id,
            body,
            user,
            audit,
            null
        );

        const totalLabs = await replaceLaboratoriosReferencia(connection, registro_solicitud_id, paciente_id, body.laboratorios, audit);
        const totalEvals = await replaceEvaluacionesReferencia(connection, registro_solicitud_id, paciente_id, body.evaluaciones, audit);
        await asociarExamenesPendientesASolicitud(connection, paciente_id, registro_solicitud_id, audit);
        const docsInput = body.documentos !== undefined ? body.documentos : body.documento_ids;
        const totalDocs = docsInput !== undefined
            ? await syncDocumentosReferencia(connection, registro_solicitud_id, paciente_id, docsInput, audit)
            : 0;

        const accion = estado_referencia === 'Enviada'
            ? 'Referencia enviada al centro receptor'
            : 'Borrador de precarga guardado';
        await registrarHistorialReferencia(connection, registro_solicitud_id, paciente_id, accion, null, estado_referencia, audit);

        await connection.commit();

        res.status(201).json({
            status: 'success',
            message: estado_referencia === 'Enviada'
                ? 'Referencia enviada y registrada exitosamente.'
                : 'Borrador de precarga guardado exitosamente.',
            data: {
                registro_solicitud_id,
                correlativo_centro,
                paciente_id,
                numero_historia_clinica: Number(user.rol_id) === 6 ? null : numero_historia_clinica,
                paciente_creado: pacienteCreado,
                estado_referencia,
                total_laboratorios: totalLabs,
                total_evaluaciones: totalEvals,
                total_documentos: totalDocs
            }
        });
    } catch (error) {
        await connection.rollback();
        console.error('Error en crearPrecargaReferencia:', error);
        const status = error.statusCode || 500;
        res.status(status).json({
            status: 'error',
            message: error.message || 'Error interno al guardar la precarga de referencia'
        });
    } finally {
        connection.release();
    }
};

/**
 * PUT /api/referencias/precarga/:id
 */
const actualizarPrecargaReferencia = async (req, res) => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        const { id } = req.params;
        const audit = req.audit || { audit_usu_id: '1', audit_ip: '127.0.0.1', audit_dep_id: '1' };
        const user = req.usuario || {};
        const body = req.body || {};

        const [solRows] = await connection.query(
            'SELECT paciente_id, centro_salud_id, usuario_referencia_id, audit_usu_id FROM registro_solicitud WHERE id = ? LIMIT 1',
            [id]
        );
        if (solRows.length === 0) {
            await connection.rollback();
            return res.status(404).json({ status: 'error', message: 'Registro de solicitud de referencia no encontrado' });
        }

        if (!body.paciente_id) {
            body.paciente_id = solRows[0].paciente_id;
        }

        if (Number(user.rol_id) === 6) {
            const centrosUsuario = await getCentrosUsuarioActualizados(user, connection);
            const rSol = solRows[0];
            const esPropio = Number(rSol.usuario_referencia_id) === Number(user.id) ||
                             String(rSol.audit_usu_id) === String(user.id) ||
                             centrosUsuario.includes(Number(rSol.centro_salud_id));
            if (!esPropio) {
                await connection.rollback();
                return res.status(403).json({ status: 'error', message: 'No tiene permiso para modificar esta referencia.' });
            }
        }

        if (Number(user.rol_id) === 2) {
            const centrosUsuario = await getCentrosUsuarioActualizados(user, connection);
            if (centrosUsuario.length === 0 || !centrosUsuario.includes(Number(solRows[0].centro_salud_id))) {
                await connection.rollback();
                return res.status(403).json({ status: 'error', message: 'Solo puede editar referencias registradas en su centro de salud.' });
            }

            body.paciente_id = solRows[0].paciente_id;
            const { paciente_id, numero_historia_clinica } = await upsertPacienteYRepresentante(connection, body, audit, { allowIdentityUpdate: true });
            const { registro_solicitud_id, estado_referencia, estatus } = await updateCitaRedEnlace(connection, id, body, audit);
            const docsInputRol2 = body.documentos !== undefined ? body.documentos : body.documento_ids;
            if (docsInputRol2 !== undefined) {
                await syncDocumentosReferencia(connection, registro_solicitud_id, paciente_id, docsInputRol2, audit);
            }
            await registrarHistorialReferencia(
                connection,
                registro_solicitud_id,
                paciente_id,
                'Datos de paciente, representante, clínicos de referencia y cita actualizados por Red de Enlace',
                estado_referencia,
                estado_referencia,
                audit
            );

            await connection.commit();
            return res.json({
                status: 'success',
                message: 'Datos del paciente, representante y cita actualizados exitosamente.',
                data: {
                    registro_solicitud_id,
                    paciente_id,
                    numero_historia_clinica,
                    estado_referencia,
                    estatus
                }
            });
        }

        // Centro de Referencia / Admin: permite editar todos los campos del paciente sin bloqueo
        const { paciente_id, numero_historia_clinica } = await upsertPacienteYRepresentante(connection, body, audit, { allowIdentityUpdate: true });
        const { registro_solicitud_id, correlativo_centro, estado_referencia, estado_anterior } = await upsertSolicitudReferencia(connection, paciente_id, body, user, audit, id);
        const totalLabs = await replaceLaboratoriosReferencia(connection, registro_solicitud_id, paciente_id, body.laboratorios, audit);
        const totalEvals = await replaceEvaluacionesReferencia(connection, registro_solicitud_id, paciente_id, body.evaluaciones, audit);
        await asociarExamenesPendientesASolicitud(connection, paciente_id, registro_solicitud_id, audit);
        const docsInput = body.documentos !== undefined ? body.documentos : body.documento_ids;
        const totalDocs = docsInput !== undefined
            ? await syncDocumentosReferencia(connection, registro_solicitud_id, paciente_id, docsInput, audit)
            : 0;

        const accion = (estado_anterior !== 'Enviada' && estado_referencia === 'Enviada')
            ? 'Referencia enviada al centro receptor'
            : (estado_referencia === 'Enviada' ? 'Referencia enviada actualizada' : 'Borrador de precarga actualizado');
        await registrarHistorialReferencia(connection, registro_solicitud_id, paciente_id, accion, estado_anterior, estado_referencia, audit);

        await connection.commit();

        res.json({
            status: 'success',
            message: estado_referencia === 'Enviada'
                ? 'Referencia actualizada y enviada exitosamente.'
                : 'Borrador de precarga actualizado exitosamente.',
            data: {
                registro_solicitud_id,
                correlativo_centro,
                paciente_id,
                numero_historia_clinica: Number(user.rol_id) === 6 ? null : numero_historia_clinica,
                estado_referencia,
                total_laboratorios: totalLabs,
                total_evaluaciones: totalEvals,
                total_documentos: totalDocs
            }
        });
    } catch (error) {
        await connection.rollback();
        console.error('Error en actualizarPrecargaReferencia:', error);
        const status = error.statusCode || 500;
        res.status(status).json({
            status: 'error',
            message: error.message || 'Error interno al actualizar la precarga de referencia'
        });
    } finally {
        connection.release();
    }
};

/**
 * POST /api/referencias/documentos/upload
 */
const subirDocumentoReferencia = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ status: 'error', message: 'Debe seleccionar un archivo PDF o imagen.' });
        }
        const audit = req.audit || { audit_usu_id: '1', audit_ip: '127.0.0.1', audit_dep_id: '1' };
        const regSolId = req.body.registro_solicitud_id ? Number(req.body.registro_solicitud_id) : 0;
        const pacId = req.body.paciente_id ? Number(req.body.paciente_id) : null;
        const descripcion = req.body.descripcion ? String(req.body.descripcion).trim().slice(0, 255) : null;
        const rutaEncriptada = encrypt(req.file.path);

        const [ins] = await db.query(
            `INSERT INTO referencia_documento (
                registro_solicitud_id, paciente_id, nombre_original, nombre_archivo, ruta_archivo,
                mime_type, tipo_mime, tamano_bytes, descripcion, estatus, audit_usu_id, audit_ip, audit_dep_id
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
            [
                regSolId,
                pacId,
                req.file.originalname,
                req.file.filename,
                rutaEncriptada,
                req.file.mimetype || null,
                req.file.mimetype || null,
                req.file.size || null,
                descripcion,
                audit.audit_usu_id,
                audit.audit_ip,
                audit.audit_dep_id
            ]
        );

        res.status(201).json({
            status: 'success',
            message: 'Documento adjuntado correctamente.',
            data: {
                id: ins.insertId,
                registro_solicitud_id: regSolId,
                nombre_original: req.file.originalname,
                mime_type: req.file.mimetype || null,
                tamano_bytes: req.file.size || null,
                descripcion
            }
        });
    } catch (error) {
        console.error('Error al subir documento de referencia:', error);
        res.status(500).json({ status: 'error', message: 'Error al subir documento adjunto', error: error.message });
    }
};

const resolveDocumentoPermitido = async (docId, user) => {
    const [rows] = await db.query('SELECT * FROM referencia_documento WHERE id = ? AND estatus = 1 LIMIT 1', [docId]);
    if (rows.length === 0) return { errorStatus: 404, message: 'Documento adjunto no encontrado.' };
    const doc = rows[0];

    if (doc.registro_solicitud_id > 0) {
        const [solRows] = await db.query(
            'SELECT centro_salud_id, usuario_referencia_id, audit_usu_id FROM registro_solicitud WHERE id = ? LIMIT 1',
            [doc.registro_solicitud_id]
        );
        if (solRows.length > 0) {
            const rolId = Number(user?.rol_id);
            const rSol = solRows[0];
            const centrosUsuario = await getCentrosUsuarioActualizados(user);
            if (rolId === 6) {
                const ok = Number(rSol.usuario_referencia_id) === Number(user.id) ||
                           String(rSol.audit_usu_id) === String(user.id) ||
                           centrosUsuario.includes(Number(rSol.centro_salud_id));
                if (!ok) return { errorStatus: 403, message: 'No tiene permiso para acceder a este documento.' };
            } else if (rolId === 2) {
                if (centrosUsuario.length === 0 || !centrosUsuario.includes(Number(rSol.centro_salud_id))) {
                    return { errorStatus: 403, message: 'Solo puede acceder a documentos de su centro de salud.' };
                }
            }
        }
    }
    return { doc };
};

const verDocumentoReferencia = async (req, res) => {
    try {
        const check = await resolveDocumentoPermitido(req.params.docId, req.usuario);
        if (check.errorStatus) {
            return res.status(check.errorStatus).json({ status: 'error', message: check.message });
        }
        const doc = check.doc;
        const rutaReal = decrypt(doc.ruta_archivo);
        if (!fs.existsSync(rutaReal)) {
            return res.status(404).json({ status: 'error', message: 'El archivo físico no existe en el servidor.' });
        }
        const bitmap = fs.readFileSync(rutaReal);
        const ext = path.extname(doc.nombre_original || rutaReal).toLowerCase().replace('.', '');
        const mimeType = doc.mime_type || (ext === 'pdf' ? 'application/pdf' : `image/${ext === 'jpg' ? 'jpeg' : ext}`);
        res.json({
            status: 'success',
            data: {
                id: doc.id,
                nombre: doc.nombre_original,
                extension: ext,
                mime: mimeType,
                base64: `data:${mimeType};base64,${bitmap.toString('base64')}`
            }
        });
    } catch (error) {
        console.error('Error al visualizar documento de referencia:', error);
        res.status(500).json({ status: 'error', message: 'Error al obtener documento adjunto', error: error.message });
    }
};

const descargarDocumentoReferencia = async (req, res) => {
    try {
        const check = await resolveDocumentoPermitido(req.params.docId, req.usuario);
        if (check.errorStatus) {
            return res.status(check.errorStatus).json({ status: 'error', message: check.message });
        }
        const doc = check.doc;
        const rutaReal = decrypt(doc.ruta_archivo);
        if (!fs.existsSync(rutaReal)) {
            return res.status(404).json({ status: 'error', message: 'El archivo físico no existe en el servidor.' });
        }
        res.download(rutaReal, doc.nombre_original);
    } catch (error) {
        console.error('Error al descargar documento de referencia:', error);
        res.status(500).json({ status: 'error', message: 'Error al descargar documento adjunto', error: error.message });
    }
};

const eliminarDocumentoReferencia = async (req, res) => {
    try {
        const check = await resolveDocumentoPermitido(req.params.docId, req.usuario);
        if (check.errorStatus) {
            return res.status(check.errorStatus).json({ status: 'error', message: check.message });
        }
        await db.query('UPDATE referencia_documento SET estatus = 0 WHERE id = ?', [req.params.docId]);
        res.json({ status: 'success', message: 'Documento eliminado correctamente.' });
    } catch (error) {
        console.error('Error al eliminar documento de referencia:', error);
        res.status(500).json({ status: 'error', message: 'Error al eliminar documento adjunto', error: error.message });
    }
};

module.exports = {
    buscarPacientePorDocumento,
    getCatalogosPrecarga,
    listarHistoricoReferencias,
    getReferenciaPorId,
    crearPrecargaReferencia,
    actualizarPrecargaReferencia,
    subirDocumentoReferencia,
    verDocumentoReferencia,
    descargarDocumentoReferencia,
    eliminarDocumentoReferencia
};

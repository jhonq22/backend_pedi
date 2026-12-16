// controllers/pacienteController.js
const db = require('../config/db');
const { calcularEdadDesglosada } = require('../helpers/edadHelper');

const limpiarPrefijoV = (val) => {
    if (!val) return '';
    return String(val).trim().toUpperCase().replace(/^V-?(?=\d)/i, '');
};

/**
 * Función auxiliar para parsear campos que pueden venir como JSON string, array o lista separada por comas
 */
const parseJsonField = (val) => {
    if (!val) return [];
    if (Array.isArray(val)) return val;
    try {
        const parsed = JSON.parse(val);
        return Array.isArray(parsed) ? parsed : [parsed];
    } catch (e) {
        if (typeof val === 'string' && val.includes(',')) {
            return val.split(',').map(s => s.trim()).filter(Boolean);
        }
        return [val];
    }
};

/**
 * Función auxiliar para construir la regla formal HCIL
 */
const derivarCodigoHCIL = (datos) => {
    const tipoDoc = String(datos.tipo_documento || '').toLowerCase();
    const esNoPosee = tipoDoc === 'no_posee' || datos.tipo_documento_id === 3 || datos.es_cedula_madre;

    // Si posee cédula o pasaporte directo
    if (datos.numero_documento && !esNoPosee) {
        return String(datos.numero_documento).trim().toUpperCase();
    }
    // Si no posee documento formal y se utiliza la cédula materna + número de hijo + R (sin anteponer V)
    if (datos.cedula_madre_numero && datos.numero_hijo) {
        const prefijo = (datos.cedula_madre_prefijo || '').trim().toUpperCase();
        const prefSinV = prefijo && prefijo !== 'V' ? prefijo : '';
        const cedula = String(datos.cedula_madre_numero).trim().replace(/\D/g, '');
        const hijo = String(datos.numero_hijo).trim();
        return `${prefSinV}${cedula}${hijo}R`;
    }
    // Caso de contingencia provisional (numérico, sin prefijo V)
    return `${Date.now().toString().slice(-8)}`;
};

/**
 * Normaliza nombres/apellidos de contacto entre formato separado (4 campos) y combinado
 */
const normalizarNombreContacto = ({
    primer_nombre,
    segundo_nombre,
    primer_apellido,
    segundo_apellido,
    nombres,
    apellidos
} = {}) => {
    const splitTwo = (raw) => {
        const clean = String(raw || '').trim().replace(/\s+/g, ' ');
        if (!clean) return { p1: null, p2: null };
        const idx = clean.indexOf(' ');
        if (idx === -1) return { p1: clean.slice(0, 60), p2: null };
        return { p1: clean.slice(0, idx).slice(0, 60), p2: clean.slice(idx + 1).trim().slice(0, 60) || null };
    };
    const p1 = primer_nombre && String(primer_nombre).trim() ? String(primer_nombre).trim().slice(0, 60) : splitTwo(nombres).p1;
    const p2 = primer_nombre && String(primer_nombre).trim()
        ? (segundo_nombre && String(segundo_nombre).trim() ? String(segundo_nombre).trim().slice(0, 60) : null)
        : splitTwo(nombres).p2;
    const a1 = primer_apellido && String(primer_apellido).trim() ? String(primer_apellido).trim().slice(0, 60) : splitTwo(apellidos).p1;
    const a2 = primer_apellido && String(primer_apellido).trim()
        ? (segundo_apellido && String(segundo_apellido).trim() ? String(segundo_apellido).trim().slice(0, 60) : null)
        : splitTwo(apellidos).p2;
    const nombresJoined = [p1, p2].filter(Boolean).join(' ').slice(0, 120) || (nombres ? String(nombres).trim().slice(0, 120) : null);
    const apellidosJoined = [a1, a2].filter(Boolean).join(' ').slice(0, 120) || (apellidos ? String(apellidos).trim().slice(0, 120) : null);
    return {
        primer_nombre: p1,
        segundo_nombre: p2,
        primer_apellido: a1,
        segundo_apellido: a2,
        nombres: nombresJoined,
        apellidos: apellidosJoined
    };
};

/**
 * Listar pacientes con paginación y búsqueda
 */
const getPacientes = async (req, res) => {
    try {
        const { q, estatus = 1, tipo_vista, actualizado_info_salud, fecha, fecha_inicio, fecha_fin, fecha_desde, fecha_hasta, limit = 50, offset = 0 } = req.query;

        const whereClauses = ['p.estatus = ?'];
        const whereParams = [estatus];

        // Si es Red de Enlace (rol_id = 2), filtrar solo pacientes con solicitudes en su centro_salud_id
        if (Number(req.usuario?.rol_id) === 2) {
            const rawCentro = req.usuario?.centro_salud_id;
            const centrosIds = Array.isArray(rawCentro)
                ? rawCentro.map(Number).filter(n => !isNaN(n))
                : String(rawCentro || '')
                    .replace(/[\[\]\s"]/g, '')
                    .split(',')
                    .map(Number)
                    .filter(n => n > 0 && !isNaN(n));

            if (centrosIds.length > 0) {
                whereClauses.push('EXISTS (SELECT 1 FROM registro_solicitud rs WHERE rs.paciente_id = p.id AND rs.centro_salud_id IN (?))');
                whereParams.push(centrosIds);
            } else {
                whereClauses.push('1 = 0');
            }
        }

        if (q) {
            whereClauses.push(`(
                p.numero_historia_clinica LIKE ? OR
                p.numero_documento LIKE ? OR
                p.cedula_madre_numero LIKE ? OR
                p.primer_nombre LIKE ? OR
                p.primer_apellido LIKE ? OR
                CONCAT_WS(' ', p.primer_nombre, p.primer_apellido) LIKE ? OR
                EXISTS (
                    SELECT 1 FROM registro_solicitud rs_q
                    LEFT JOIN lista_centro_salud lcs_q ON lcs_q.id = rs_q.centro_salud_id
                    WHERE rs_q.paciente_id = p.id
                      AND (rs_q.centro_origen_nombre LIKE ? OR lcs_q.descripcion LIKE ?)
                )
            )`);
            const term = `%${q}%`;
            whereParams.push(term, term, term, term, term, term, term, term);
        }

        const fInicioRaw = fecha_inicio || fecha_desde;
        const fFinRaw = fecha_fin || fecha_hasta;
        const desdeStr = fInicioRaw ? String(fInicioRaw).trim().slice(0, 10) : '';
        const hastaStr = fFinRaw ? String(fFinRaw).trim().slice(0, 10) : '';

        if (fecha) {
            const fechaStr = String(fecha).trim().slice(0, 10);
            if (fechaStr) {
                whereClauses.push(`(
                    DATE(p.fecha_creacion) = ? OR
                    EXISTS (
                        SELECT 1 FROM registro_solicitud rs_f
                        WHERE rs_f.paciente_id = p.id
                          AND (DATE(rs_f.fecha_cita) = ? OR DATE(rs_f.fecha_solicitud) = ?)
                    )
                )`);
                whereParams.push(fechaStr, fechaStr, fechaStr);
            }
        } else if (desdeStr || hastaStr) {
            const creacionConds = [];
            const creacionParams = [];
            const solConds = [];
            const solParams = [];

            if (desdeStr) {
                creacionConds.push('DATE(p.fecha_creacion) >= ?');
                creacionParams.push(desdeStr);
                solConds.push('DATE(COALESCE(rs_f.fecha_cita, rs_f.fecha_solicitud)) >= ?');
                solParams.push(desdeStr);
            }
            if (hastaStr) {
                creacionConds.push('DATE(p.fecha_creacion) <= ?');
                creacionParams.push(hastaStr);
                solConds.push('DATE(COALESCE(rs_f.fecha_cita, rs_f.fecha_solicitud)) <= ?');
                solParams.push(hastaStr);
            }

            whereClauses.push(`(
                (${creacionConds.join(' AND ')}) OR
                EXISTS (
                    SELECT 1 FROM registro_solicitud rs_f
                    WHERE rs_f.paciente_id = p.id
                      AND (${solConds.join(' AND ')})
                )
            )`);
            whereParams.push(...creacionParams, ...solParams);
        }

        const vistaInfo = String(tipo_vista || '').trim().toLowerCase();
        if (vistaInfo === 'actualizados' || vistaInfo === 'historia' || String(actualizado_info_salud) === '1') {
            whereClauses.push(`COALESCE((SELECT rs_is.actualizado_info_salud FROM registro_solicitud rs_is WHERE rs_is.paciente_id = p.id ORDER BY rs_is.id DESC LIMIT 1), 0) = 1`);
        } else if (vistaInfo === 'programados' || vistaInfo === 'pendientes' || String(actualizado_info_salud) === '0') {
            whereClauses.push(`COALESCE((SELECT rs_is.actualizado_info_salud FROM registro_solicitud rs_is WHERE rs_is.paciente_id = p.id ORDER BY rs_is.id DESC LIMIT 1), 0) = 0`);
        }

        const whereSql = whereClauses.join(' AND ');

        const query = `
            SELECT 
                p.id,
                p.numero_historia_clinica,
                p.tipo_documento_id,
                p.tipo_documento,
                p.prefijo_documento,
                COALESCE(
                    td.nombre,
                    CASE 
                        WHEN LOWER(p.tipo_documento) = 'cedula' THEN 'CÉDULA'
                        WHEN LOWER(p.tipo_documento) = 'pasaporte' THEN 'PASAPORTE'
                        WHEN LOWER(p.tipo_documento) IN ('no_posee', 'no_cedulado') THEN 'NO CEDULADO'
                        WHEN LOWER(p.tipo_documento) = 'sin_documento' THEN 'SIN DOCUMENTO'
                        ELSE NULL
                    END,
                    'CÉDULA'
                ) AS tipo_documento_nombre,
                p.numero_documento,
                p.es_cedula_madre,
                p.cedula_madre_prefijo,
                p.cedula_madre_numero,
                p.numero_hijo,
                p.primer_nombre,
                p.segundo_nombre,
                p.primer_apellido,
                p.segundo_apellido,
                CONCAT_WS(' ', p.primer_nombre, p.segundo_nombre, p.primer_apellido, p.segundo_apellido) AS nombre_completo,
                p.fecha_nacimiento,
                p.edad_informada,
                p.unidad_edad_informada,
                p.sexo_id,
                COALESCE(NULLIF(p.sexo, ''), s.nombre) AS sexo_nombre,
                p.sexo,
                p.pais_residencia,
                p.estado_residencia,
                p.ciudad_residencia,
                p.municipio_residencia,
                p.parroquia_residencia,
                p.direccion_completa,
                (
                    SELECT COALESCE(NULLIF(TRIM(rs_c.centro_origen_nombre), ''), lcs.descripcion)
                    FROM registro_solicitud rs_c
                    LEFT JOIN lista_centro_salud lcs ON lcs.id = rs_c.centro_salud_id
                    WHERE rs_c.paciente_id = p.id
                    ORDER BY rs_c.id DESC
                    LIMIT 1
                ) AS centro_referencia_nombre,
                COALESCE(NULLIF(p.contacto_telefono_principal, ''), c.telefono_principal) AS contacto_telefono_principal,
                p.contacto_primer_nombre,
                p.contacto_segundo_nombre,
                p.contacto_primer_apellido,
                p.contacto_segundo_apellido,
                COALESCE(NULLIF(CONCAT_WS(' ', p.contacto_primer_nombre, p.contacto_segundo_nombre), ''), p.contacto_nombres) AS contacto_nombres,
                COALESCE(NULLIF(CONCAT_WS(' ', p.contacto_primer_apellido, p.contacto_segundo_apellido), ''), p.contacto_apellidos) AS contacto_apellidos,
                (
                    SELECT DATE_FORMAT(COALESCE(rs_last.fecha_cita, rs_last.fecha_solicitud), '%Y-%m-%d')
                    FROM registro_solicitud rs_last
                    WHERE rs_last.paciente_id = p.id
                    ORDER BY rs_last.id DESC
                    LIMIT 1
                ) AS fecha_cita_programada,
                (
                    SELECT DATE_FORMAT(COALESCE(rs_last.fecha_cita, rs_last.fecha_solicitud), '%Y-%m-%d')
                    FROM registro_solicitud rs_last
                    WHERE rs_last.paciente_id = p.id
                    ORDER BY rs_last.id DESC
                    LIMIT 1
                ) AS fecha_cita,
                COALESCE((
                    SELECT rs_last.actualizado_info_salud
                    FROM registro_solicitud rs_last
                    WHERE rs_last.paciente_id = p.id
                    ORDER BY rs_last.id DESC
                    LIMIT 1
                ), 0) AS actualizado_info_salud,
                (
                    SELECT rs_last.fecha_actualizacion_info_salud
                    FROM registro_solicitud rs_last
                    WHERE rs_last.paciente_id = p.id
                    ORDER BY rs_last.id DESC
                    LIMIT 1
                ) AS fecha_actualizacion_info_salud,
                p.estatus,
                p.fecha_creacion,
                p.fecha_actualizacion
            FROM paciente p
            LEFT JOIN lista_tipo_general td ON p.tipo_documento_id = td.id AND td.tipo = 'tipo_documento'
            LEFT JOIN lista_tipo_general s ON p.sexo_id = s.id AND s.tipo = 'sexo'
            LEFT JOIN paciente_contacto_responsable c ON p.id = c.paciente_id AND c.estatus = 1
            WHERE ${whereSql}
            ORDER BY p.id DESC
            LIMIT ? OFFSET ?
        `;

        const [rows] = await db.query(query, [...whereParams, Number(limit), Number(offset)]);

        const enrichedRows = rows.map(r => {
            const edadObj = calcularEdadDesglosada(r.fecha_nacimiento);
            const edadTxt = edadObj
                ? edadObj.texto
                : (r.edad_informada ? `${r.edad_informada} ${String(r.unidad_edad_informada || 'AÑOS').toUpperCase()}` : '');
            return {
                ...r,
                numero_historia_clinica: limpiarPrefijoV(r.numero_historia_clinica),
                prefijo_documento: r.prefijo_documento || (r.numero_documento && String(r.tipo_documento || '').toLowerCase().includes('ced') ? 'V' : r.prefijo_documento),
                edad_texto: edadTxt
            };
        });

        const countQuery = `SELECT COUNT(*) as total FROM paciente p WHERE ${whereSql}`;
        const [totalRows] = await db.query(countQuery, whereParams);

        res.json({
            status: 'success',
            total: totalRows[0].total,
            limit: Number(limit),
            offset: Number(offset),
            data: enrichedRows
        });
    } catch (error) {
        console.error('Error al listar pacientes:', error);
        res.status(500).json({ status: 'error', message: 'Error interno al consultar pacientes', error: error.message });
    }
};

/**
 * Obtener un paciente específico con sus contactos y nacionalidades
 */
const getPacientePorId = async (req, res) => {
    try {
        const { id } = req.params;

        // 1. Datos del paciente
        const [pacientes] = await db.query(
            `SELECT p.*,
                    COALESCE(NULLIF(p.sexo, ''), s.nombre) AS sexo_nombre,
                    COALESCE(
                        td.nombre,
                        CASE 
                            WHEN p.tipo_documento = 'cedula' THEN 'Cédula'
                            WHEN p.tipo_documento = 'pasaporte' THEN 'Pasaporte'
                            WHEN p.tipo_documento = 'no_posee' THEN 'No posee'
                            ELSE NULL
                        END,
                        'Documento'
                    ) AS tipo_documento_nombre,
                    idioma.nombre AS idioma_nombre,
                    etnia.nombre AS etnia_nombre
             FROM paciente p
             LEFT JOIN lista_tipo_general s ON p.sexo_id = s.id AND s.tipo = 'sexo'
             LEFT JOIN lista_tipo_general td ON p.tipo_documento_id = td.id AND td.tipo = 'tipo_documento'
             LEFT JOIN lista_tipo_general idioma ON p.idioma_preferido_id = idioma.id
             LEFT JOIN lista_tipo_general etnia ON p.etnia_id = etnia.id
             WHERE p.id = ?`,
            [id]
        );

        if (pacientes.length === 0) {
            return res.status(404).json({ status: 'error', message: 'Paciente no encontrado' });
        }

        const paciente = pacientes[0];
        paciente.numero_historia_clinica = limpiarPrefijoV(paciente.numero_historia_clinica);
        paciente.nombre_completo = [paciente.primer_nombre, paciente.segundo_nombre, paciente.primer_apellido, paciente.segundo_apellido].filter(Boolean).join(' ').trim();
        paciente.edad_desglosada = calcularEdadDesglosada(paciente.fecha_nacimiento);
        paciente.edad_texto = paciente.edad_desglosada
            ? paciente.edad_desglosada.texto
            : (paciente.edad_informada ? `${paciente.edad_informada} ${String(paciente.unidad_edad_informada || 'AÑOS').toUpperCase()}` : 'SIN REGISTRAR');

        // 2. Contactos responsables
        const [contactos] = await db.query(
            `SELECT c.*,
                    par.nombre AS parentesco_nombre,
                    td.nombre AS tipo_documento_nombre
             FROM paciente_contacto_responsable c
             LEFT JOIN lista_tipo_general par ON c.parentesco_id = par.id
             LEFT JOIN lista_tipo_general td ON c.tipo_documento_id = td.id
             WHERE c.paciente_id = ? AND c.estatus = 1
             ORDER BY c.id ASC`,
            [id]
        );

        // 3. Nacionalidades
        const [nacionalidades] = await db.query(
            `SELECT pn.nacionalidad_id
             FROM paciente_nacionalidad pn
             WHERE pn.paciente_id = ?`,
            [id]
        );

        // 4. Solicitudes asociadas y solicitud activa
        let [solicitudes] = await db.query(
            `SELECT rs.*,
                    TRIM(BOTH '\n' FROM TRIM(BOTH '\r' FROM TRIM(COALESCE(NULLIF(TRIM(rs.centro_origen_nombre), ''), cs.descripcion)))) AS centro_origen_nombre,
                    cs.descripcion AS centro_salud_nombre,
                    top.nombre AS tipo_operacion_nombre,
                    tc.nombre AS tipo_cita_nombre,
                    COALESCE(tp.nombre, top.nombre) AS procedimiento_nombre,
                    COALESCE(td.nombre, rs.diagnostico_motivo) AS diagnostico_motivo_nombre
             FROM registro_solicitud rs
             LEFT JOIN lista_centro_salud cs ON rs.centro_salud_id = cs.id
             LEFT JOIN tipo_operacion top ON rs.tipo_operacion_id = top.id
             LEFT JOIN lista_tipo_general tc ON rs.tipo_cita_id = tc.id
             LEFT JOIN lista_tipo_general tp ON rs.procedimiento_planificado_id = tp.id
             LEFT JOIN lista_tipo_general td ON rs.diagnostico_motivo_id = td.id
             WHERE rs.paciente_id = ?
             ORDER BY rs.id DESC`,
            [id]
        );

        if (solicitudes.length === 0) {
            const [insSol] = await db.query(
                `INSERT INTO registro_solicitud (paciente_id, centro_salud_id, tipo_operacion_id, fecha_solicitud, fecha_cita, estatus, observacion_general, audit_usu_id, audit_ip, audit_dep_id)
                 VALUES (?, 4, 1, CURDATE(), CURDATE(), 'Programada', 'Solicitud inicial generada automáticamente', '1', '127.0.0.1', '1')`,
                [id]
            );
            const [nueva] = await db.query(
                `SELECT rs.*,
                        cs.descripcion AS centro_salud_nombre,
                        top.nombre AS tipo_operacion_nombre,
                        tc.nombre AS tipo_cita_nombre,
                        COALESCE(tp.nombre, top.nombre) AS procedimiento_nombre,
                        COALESCE(td.nombre, rs.diagnostico_motivo) AS diagnostico_motivo_nombre
                 FROM registro_solicitud rs
                 LEFT JOIN lista_centro_salud cs ON rs.centro_salud_id = cs.id
                 LEFT JOIN tipo_operacion top ON rs.tipo_operacion_id = top.id
                 LEFT JOIN lista_tipo_general tc ON rs.tipo_cita_id = tc.id
                 LEFT JOIN lista_tipo_general tp ON rs.procedimiento_planificado_id = tp.id
                 LEFT JOIN lista_tipo_general td ON rs.diagnostico_motivo_id = td.id
                 WHERE rs.id = ?`,
                [insSol.insertId]
            );
            solicitudes = nueva;
        }

        // Parsear arrays de nacionalidades, otros_idiomas, etnias
        let rowNacionalidades = parseJsonField(paciente.nacionalidades);
        if (rowNacionalidades.length === 0 && nacionalidades.length > 0) {
            rowNacionalidades = nacionalidades.map(n => n.nacionalidad_id);
        }
        paciente.nacionalidades = rowNacionalidades;
        paciente.otros_idiomas = parseJsonField(paciente.otros_idiomas);
        paciente.etnias = parseJsonField(paciente.etnias);

        // Si contactos en tabla secundaria está vacía, pero existen datos directos:
        if (contactos.length === 0 && (paciente.contacto_primer_nombre || paciente.contacto_nombres || paciente.contacto_telefono_principal)) {
            const normDirecto = normalizarNombreContacto({
                primer_nombre: paciente.contacto_primer_nombre,
                segundo_nombre: paciente.contacto_segundo_nombre,
                primer_apellido: paciente.contacto_primer_apellido,
                segundo_apellido: paciente.contacto_segundo_apellido,
                nombres: paciente.contacto_nombres,
                apellidos: paciente.contacto_apellidos
            });
            contactos.push({
                primer_nombre: normDirecto.primer_nombre,
                segundo_nombre: normDirecto.segundo_nombre,
                primer_apellido: normDirecto.primer_apellido,
                segundo_apellido: normDirecto.segundo_apellido,
                nombres: normDirecto.nombres,
                apellidos: normDirecto.apellidos,
                parentesco: paciente.contacto_parentesco || 'Madre',
                parentesco_nombre: paciente.contacto_parentesco || 'Madre',
                parentesco_otro: paciente.contacto_parentesco_otro,
                tipo_documento: paciente.contacto_tipo_documento || 'Cédula',
                tipo_documento_nombre: paciente.contacto_tipo_documento || 'Cédula',
                numero_documento: paciente.contacto_numero_documento,
                telefono_principal: paciente.contacto_telefono_principal,
                telefono_secundario: paciente.contacto_telefono_secundario,
                telefono_adicional: paciente.contacto_telefono_adicional,
                correo_electronico: paciente.contacto_correo_electronico,
                red_social: paciente.contacto_red_social
            });
        } else if (contactos.length > 0) {
            const normC0 = normalizarNombreContacto({
                primer_nombre: paciente.contacto_primer_nombre || contactos[0].primer_nombre,
                segundo_nombre: paciente.contacto_segundo_nombre || contactos[0].segundo_nombre,
                primer_apellido: paciente.contacto_primer_apellido || contactos[0].primer_apellido,
                segundo_apellido: paciente.contacto_segundo_apellido || contactos[0].segundo_apellido,
                nombres: paciente.contacto_nombres || contactos[0].nombres,
                apellidos: paciente.contacto_apellidos || contactos[0].apellidos
            });
            paciente.contacto_primer_nombre = normC0.primer_nombre;
            paciente.contacto_segundo_nombre = normC0.segundo_nombre;
            paciente.contacto_primer_apellido = normC0.primer_apellido;
            paciente.contacto_segundo_apellido = normC0.segundo_apellido;
            if (!paciente.contacto_nombres) paciente.contacto_nombres = normC0.nombres;
            if (!paciente.contacto_apellidos) paciente.contacto_apellidos = normC0.apellidos;
            contactos[0].primer_nombre = contactos[0].primer_nombre || normC0.primer_nombre;
            contactos[0].segundo_nombre = contactos[0].segundo_nombre || normC0.segundo_nombre;
            contactos[0].primer_apellido = contactos[0].primer_apellido || normC0.primer_apellido;
            contactos[0].segundo_apellido = contactos[0].segundo_apellido || normC0.segundo_apellido;
            if (!contactos[0].nombres) contactos[0].nombres = normC0.nombres;
            if (!contactos[0].apellidos) contactos[0].apellidos = normC0.apellidos;
            if (!paciente.contacto_nacionalidad) paciente.contacto_nacionalidad = contactos[0].nacionalidad;
            if (!paciente.contacto_parentesco) paciente.contacto_parentesco = contactos[0].parentesco || contactos[0].parentesco_nombre;
            if (!paciente.contacto_parentesco_otro) paciente.contacto_parentesco_otro = contactos[0].parentesco_otro;
            if (!paciente.contacto_tipo_documento) paciente.contacto_tipo_documento = contactos[0].tipo_documento || contactos[0].tipo_documento_nombre;
            if (!paciente.contacto_prefijo_documento) paciente.contacto_prefijo_documento = contactos[0].prefijo_documento;
            if (!paciente.contacto_numero_documento) paciente.contacto_numero_documento = contactos[0].numero_documento;
            if (!paciente.contacto_telefono_principal) paciente.contacto_telefono_principal = contactos[0].telefono_principal;
            if (!paciente.contacto_telefono_secundario) paciente.contacto_telefono_secundario = contactos[0].telefono_secundario;
            if (!paciente.contacto_telefono_adicional) paciente.contacto_telefono_adicional = contactos[0].telefono_adicional;
            if (!paciente.contacto_correo_electronico) paciente.contacto_correo_electronico = contactos[0].correo_electronico;
            if (!paciente.contacto_red_social) paciente.contacto_red_social = contactos[0].red_social;
        }

        paciente.contactos = contactos;
        paciente.solicitudes = solicitudes;
        paciente.solicitud_activa = solicitudes[0] || null;
        paciente.registro_solicitud_id = solicitudes[0]?.id || null;

        res.json({
            status: 'success',
            data: paciente
        });
    } catch (error) {
        console.error('Error al obtener paciente:', error);
        res.status(500).json({ status: 'error', message: 'Error interno al consultar paciente', error: error.message });
    }
};

/**
 * Registrar paciente completo con contactos y nacionalidades (Transaccional)
 */
const createPaciente = async (req, res) => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        const audit = req.audit || { audit_usu_id: '1', audit_ip: '127.0.0.1', audit_dep_id: '1' };
        const {
            tipo_documento_id,
            tipo_documento,
            prefijo_documento,
            numero_documento,
            es_cedula_madre = 0,
            cedula_madre_prefijo,
            cedula_madre_numero,
            numero_hijo,
            primer_nombre,
            segundo_nombre,
            primer_apellido,
            segundo_apellido,
            fecha_nacimiento,
            edad_informada,
            unidad_edad_informada = 'años',
            sexo_id,
            sexo,
            pais_nacimiento_id,
            pais_nacimiento = 'Venezuela',
            estado_nacimiento_id,
            estado_nacimiento,
            municipio_nacimiento_id,
            municipio_nacimiento,
            parroquia_nacimiento_id,
            parroquia_nacimiento,
            ciudad_nacimiento_id,
            ciudad_nacimiento,
            lugar_nacimiento_otro,
            pais_residencia_id,
            pais_residencia = 'Venezuela',
            estado_residencia_id,
            estado_residencia,
            municipio_residencia_id,
            municipio_residencia,
            parroquia_residencia_id,
            parroquia_residencia,
            ciudad_residencia_id,
            ciudad_residencia,
            urbanizacion_sector,
            calle_avenida,
            casa_edificio,
            punto_referencia,
            direccion_completa,
            idioma_preferido_id,
            idioma_preferido = 'Español',
            requiere_interprete = 'no',
            idioma_interprete_id,
            idioma_interprete,
            idioma_interprete_otro,
            etnia_id,
            etnias = [],
            etnia_otro,
            // Arrays
            nacionalidades = [],
            otros_idiomas = [],
            // Contactos
            contactos = [],
            contacto_primer_nombre,
            contacto_segundo_nombre,
            contacto_primer_apellido,
            contacto_segundo_apellido,
            contacto_nombres,
            contacto_apellidos,
            contacto_nacionalidad,
            contacto_parentesco,
            contacto_parentesco_otro,
            contacto_tipo_documento,
            contacto_prefijo_documento,
            contacto_numero_documento,
            contacto_telefono_principal,
            contacto_telefono_secundario,
            contacto_telefono_adicional,
            contacto_correo_electronico,
            contacto_red_social
        } = req.body;

        if (!primer_nombre || !primer_apellido) {
            await connection.rollback();
            return res.status(400).json({ status: 'error', message: 'El primer nombre y primer apellido son requeridos' });
        }

        // 1. Validar duplicidad de documento propio si se proporciona cédula o pasaporte
        if (numero_documento && String(numero_documento).trim() !== '') {
            const numDocLimpio = String(numero_documento).trim();
            const [duplicadoDoc] = await connection.query(
                'SELECT id, primer_nombre, primer_apellido, numero_historia_clinica FROM paciente WHERE numero_documento = ?',
                [numDocLimpio]
            );
            if (duplicadoDoc.length > 0) {
                await connection.rollback();
                return res.status(400).json({
                    status: 'error',
                    message: `Ya existe un paciente registrado con el número de cédula/documento ${numDocLimpio} (${duplicadoDoc[0].primer_nombre} ${duplicadoDoc[0].primer_apellido} - HCIL: ${duplicadoDoc[0].numero_historia_clinica})`
                });
            }
        }

        // 2. Validar duplicidad de cédula materna y número de hijo si aplica
        const tipoDocStr = String(tipo_documento || '').toLowerCase();
        const esNoPoseeDoc = tipoDocStr === 'no_posee' || tipo_documento_id === 3 || es_cedula_madre;
        if (esNoPoseeDoc && cedula_madre_numero && numero_hijo) {
            const cedulaLimpia = String(cedula_madre_numero).trim().replace(/\D/g, '');
            const prefijoLimpio = (cedula_madre_prefijo || 'V').trim().toUpperCase();
            const [duplicadoMaterno] = await connection.query(
                `SELECT id, primer_nombre, primer_apellido, numero_historia_clinica 
                 FROM paciente 
                 WHERE cedula_madre_numero = ? AND numero_hijo = ? AND (cedula_madre_prefijo = ? OR cedula_madre_prefijo IS NULL)`,
                [cedulaLimpia, numero_hijo, prefijoLimpio]
            );
            if (duplicadoMaterno.length > 0) {
                await connection.rollback();
                return res.status(400).json({
                    status: 'error',
                    message: `Ya existe un registro con la Cédula Materna ${prefijoLimpio}-${cedulaLimpia} y el Hijo N° ${numero_hijo} (${duplicadoMaterno[0].primer_nombre} ${duplicadoMaterno[0].primer_apellido} - HCIL: ${duplicadoMaterno[0].numero_historia_clinica})`
                });
            }
        }

        // Derivar código formal HCIL
        const hcil = derivarCodigoHCIL(req.body);

        // Verificar si la historia clínica ya está registrada
        const [existente] = await connection.query(
            'SELECT id FROM paciente WHERE numero_historia_clinica = ?',
            [hcil]
        );
        if (existente.length > 0) {
            await connection.rollback();
            return res.status(400).json({
                status: 'error',
                message: `El número de historia clínica HCIL (${hcil}) ya se encuentra asignado a otro paciente`
            });
        }

        // Preparar sincronización de contacto y campos directos
        const c0Input = Array.isArray(contactos) && contactos.length > 0 ? contactos[0] : {};
        const normContactoCreate = normalizarNombreContacto({
            primer_nombre: contacto_primer_nombre ?? c0Input.primer_nombre,
            segundo_nombre: contacto_segundo_nombre ?? c0Input.segundo_nombre,
            primer_apellido: contacto_primer_apellido ?? c0Input.primer_apellido,
            segundo_apellido: contacto_segundo_apellido ?? c0Input.segundo_apellido,
            nombres: contacto_nombres ?? c0Input.nombres,
            apellidos: contacto_apellidos ?? c0Input.apellidos
        });
        let finalContactoPrimerNombre = normContactoCreate.primer_nombre;
        let finalContactoSegundoNombre = normContactoCreate.segundo_nombre;
        let finalContactoPrimerApellido = normContactoCreate.primer_apellido;
        let finalContactoSegundoApellido = normContactoCreate.segundo_apellido;
        let finalContactoNombres = normContactoCreate.nombres;
        let finalContactoApellidos = normContactoCreate.apellidos;
        let finalContactoNacionalidad = contacto_nacionalidad;
        let finalContactoParentesco = contacto_parentesco;
        let finalContactoParentescoOtro = contacto_parentesco_otro;
        let finalContactoTipoDoc = contacto_tipo_documento;
        let finalContactoPrefijoDoc = contacto_prefijo_documento;
        let finalContactoNumDoc = contacto_numero_documento;
        let finalContactoTelPrinc = contacto_telefono_principal;
        let finalContactoTelSec = contacto_telefono_secundario;
        let finalContactoTelAdic = contacto_telefono_adicional;
        let finalContactoEmail = contacto_correo_electronico;
        let finalContactoRedSocial = contacto_red_social;

        let listaContactos = Array.isArray(contactos) ? [...contactos] : [];
        if (listaContactos.length > 0) {
            const c0 = listaContactos[0];
            if (!finalContactoNombres) finalContactoNombres = c0.nombres;
            if (!finalContactoApellidos) finalContactoApellidos = c0.apellidos;
            if (!finalContactoNacionalidad) finalContactoNacionalidad = c0.nacionalidad;
            if (!finalContactoParentesco) finalContactoParentesco = c0.parentesco || c0.parentesco_nombre;
            if (!finalContactoParentescoOtro) finalContactoParentescoOtro = c0.parentesco_otro;
            if (!finalContactoTipoDoc) finalContactoTipoDoc = c0.tipo_documento || c0.tipo_documento_nombre;
            if (!finalContactoPrefijoDoc) finalContactoPrefijoDoc = c0.prefijo_documento;
            if (!finalContactoNumDoc) finalContactoNumDoc = c0.numero_documento;
            if (!finalContactoTelPrinc) finalContactoTelPrinc = c0.telefono_principal;
            if (!finalContactoTelSec) finalContactoTelSec = c0.telefono_secundario;
            if (!finalContactoTelAdic) finalContactoTelAdic = c0.telefono_adicional;
            if (!finalContactoEmail) finalContactoEmail = c0.correo_electronico;
            if (!finalContactoRedSocial) finalContactoRedSocial = c0.red_social;
        } else if (finalContactoNombres && finalContactoApellidos) {
            listaContactos.push({
                primer_nombre: finalContactoPrimerNombre,
                segundo_nombre: finalContactoSegundoNombre,
                primer_apellido: finalContactoPrimerApellido,
                segundo_apellido: finalContactoSegundoApellido,
                nombres: finalContactoNombres,
                apellidos: finalContactoApellidos,
                nacionalidad: finalContactoNacionalidad,
                parentesco: finalContactoParentesco || 'Madre',
                parentesco_otro: finalContactoParentescoOtro,
                tipo_documento: finalContactoTipoDoc || 'Cédula',
                prefijo_documento: finalContactoPrefijoDoc || 'V',
                numero_documento: finalContactoNumDoc,
                telefono_principal: finalContactoTelPrinc || 'N/A',
                telefono_secundario: finalContactoTelSec,
                telefono_adicional: finalContactoTelAdic,
                correo_electronico: finalContactoEmail,
                red_social: finalContactoRedSocial
            });
        }

        const strNac = Array.isArray(nacionalidades) ? JSON.stringify(nacionalidades) : (nacionalidades || null);
        const strOtrosIdiomas = Array.isArray(otros_idiomas) ? JSON.stringify(otros_idiomas) : (otros_idiomas || null);
        const strEtnias = Array.isArray(etnias) ? JSON.stringify(etnias) : (etnias || null);

        let finalSexoId = sexo_id;
        if (!finalSexoId && sexo) {
            if (String(sexo).toLowerCase().includes('masc')) finalSexoId = 13;
            else if (String(sexo).toLowerCase().includes('fem')) finalSexoId = 14;
        } else if (finalSexoId == 1) {
            finalSexoId = 14;
        } else if (finalSexoId == 2) {
            finalSexoId = 13;
        }

        const tdCreateLow = String(tipo_documento || '').trim().toLowerCase();
        let finalTipoDocId = tipo_documento_id;
        if (tdCreateLow === 'cedula' || (!tipo_documento && finalTipoDocId === 1)) {
            finalTipoDocId = 10;
        } else if (tdCreateLow === 'pasaporte' || (!tipo_documento && finalTipoDocId === 2)) {
            finalTipoDocId = 11;
        } else if (tdCreateLow === 'no_posee' || (!tipo_documento && finalTipoDocId === 3)) {
            finalTipoDocId = 12;
        }

        const esVenezuelaRes = !pais_residencia || String(pais_residencia).trim().toLowerCase() === 'venezuela';
        const finalPaisResidencia = pais_residencia ? String(pais_residencia).trim() : 'Venezuela';
        const finalPaisResId = pais_residencia_id || null;
        const finalEstadoResId = estado_residencia_id || null;
        const finalEstadoRes = estado_residencia || null;
        const finalMunicipioResId = municipio_residencia_id || null;
        const finalMunicipioRes = municipio_residencia || null;
        const finalParroquiaResId = !esVenezuelaRes ? null : (parroquia_residencia_id || null);
        const finalParroquiaRes = !esVenezuelaRes ? null : (parroquia_residencia || null);
        const finalCiudadResId = esVenezuelaRes ? null : (ciudad_residencia_id || null);
        const finalCiudadRes = esVenezuelaRes ? null : (ciudad_residencia || null);

        // Insertar paciente principal
        const [resultPaciente] = await connection.query(
            `INSERT INTO paciente (
                numero_historia_clinica,
                tipo_documento_id,
                tipo_documento,
                prefijo_documento,
                numero_documento,
                es_cedula_madre,
                cedula_madre_prefijo,
                cedula_madre_numero,
                numero_hijo,
                primer_nombre,
                segundo_nombre,
                primer_apellido,
                segundo_apellido,
                fecha_nacimiento,
                edad_informada,
                unidad_edad_informada,
                sexo_id,
                sexo,
                nacionalidades,
                pais_nacimiento_id,
                pais_nacimiento,
                estado_nacimiento_id,
                estado_nacimiento,
                municipio_nacimiento_id,
                municipio_nacimiento,
                parroquia_nacimiento_id,
                parroquia_nacimiento,
                ciudad_nacimiento_id,
                ciudad_nacimiento,
                lugar_nacimiento_otro,
                pais_residencia_id,
                pais_residencia,
                estado_residencia_id,
                estado_residencia,
                municipio_residencia_id,
                municipio_residencia,
                parroquia_residencia_id,
                parroquia_residencia,
                ciudad_residencia_id,
                ciudad_residencia,
                urbanizacion_sector,
                calle_avenida,
                casa_edificio,
                punto_referencia,
                direccion_completa,
                idioma_preferido_id,
                idioma_preferido,
                otros_idiomas,
                requiere_interprete,
                idioma_interprete_id,
                idioma_interprete,
                idioma_interprete_otro,
                etnia_id,
                etnias,
                etnia_otro,
                contacto_primer_nombre,
                contacto_segundo_nombre,
                contacto_primer_apellido,
                contacto_segundo_apellido,
                contacto_nombres,
                contacto_apellidos,
                contacto_nacionalidad,
                contacto_parentesco,
                contacto_parentesco_otro,
                contacto_tipo_documento,
                contacto_prefijo_documento,
                contacto_numero_documento,
                contacto_telefono_principal,
                contacto_telefono_secundario,
                contacto_telefono_adicional,
                contacto_correo_electronico,
                contacto_red_social,
                audit_usu_id,
                audit_ip,
                audit_dep_id
            ) VALUES (
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            )`,
            [
                hcil,
                finalTipoDocId || null,
                tipo_documento || null,
                prefijo_documento || null,
                numero_documento || null,
                es_cedula_madre ? 1 : 0,
                cedula_madre_prefijo || null,
                cedula_madre_numero || null,
                numero_hijo || null,
                primer_nombre,
                segundo_nombre || null,
                primer_apellido,
                segundo_apellido || null,
                fecha_nacimiento || null,
                edad_informada || null,
                unidad_edad_informada || 'años',
                finalSexoId || null,
                sexo || null,
                strNac,
                pais_nacimiento_id || null,
                pais_nacimiento || 'Venezuela',
                estado_nacimiento_id || null,
                estado_nacimiento || null,
                municipio_nacimiento_id || null,
                municipio_nacimiento || null,
                parroquia_nacimiento_id || null,
                parroquia_nacimiento || null,
                ciudad_nacimiento_id || null,
                ciudad_nacimiento || null,
                lugar_nacimiento_otro || null,
                finalPaisResId,
                finalPaisResidencia,
                finalEstadoResId,
                finalEstadoRes,
                finalMunicipioResId,
                finalMunicipioRes,
                finalParroquiaResId,
                finalParroquiaRes,
                finalCiudadResId,
                finalCiudadRes,
                urbanizacion_sector || null,
                calle_avenida || null,
                casa_edificio || null,
                punto_referencia || null,
                direccion_completa || null,
                idioma_preferido_id || null,
                idioma_preferido || 'Español',
                strOtrosIdiomas,
                requiere_interprete || 'no',
                idioma_interprete_id || null,
                idioma_interprete || null,
                idioma_interprete_otro || null,
                etnia_id || null,
                strEtnias,
                etnia_otro || null,
                finalContactoPrimerNombre || null,
                finalContactoSegundoNombre || null,
                finalContactoPrimerApellido || null,
                finalContactoSegundoApellido || null,
                finalContactoNombres || null,
                finalContactoApellidos || null,
                finalContactoNacionalidad || null,
                finalContactoParentesco || null,
                finalContactoParentescoOtro || null,
                finalContactoTipoDoc || null,
                finalContactoPrefijoDoc || null,
                finalContactoNumDoc || null,
                finalContactoTelPrinc || null,
                finalContactoTelSec || null,
                finalContactoTelAdic || null,
                finalContactoEmail || null,
                finalContactoRedSocial || null,
                audit.audit_usu_id,
                audit.audit_ip,
                audit.audit_dep_id
            ]
        );

        const pacienteId = resultPaciente.insertId;

        // Insertar contactos responsables en tabla secundaria
        if (listaContactos.length > 0) {
            for (const c of listaContactos) {
                const cNorm = normalizarNombreContacto(c);
                if (cNorm.nombres && cNorm.apellidos) {
                    await connection.query(
                        `INSERT INTO paciente_contacto_responsable (
                            paciente_id,
                            primer_nombre,
                            segundo_nombre,
                            primer_apellido,
                            segundo_apellido,
                            nombres,
                            apellidos,
                            nacionalidad,
                            parentesco_id,
                            parentesco,
                            parentesco_otro,
                            tipo_documento_id,
                            tipo_documento,
                            prefijo_documento,
                            numero_documento,
                            telefono_principal,
                            telefono_secundario,
                            telefono_adicional,
                            correo_electronico,
                            red_social,
                            audit_usu_id,
                            audit_ip,
                            audit_dep_id
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [
                            pacienteId,
                            cNorm.primer_nombre,
                            cNorm.segundo_nombre,
                            cNorm.primer_apellido,
                            cNorm.segundo_apellido,
                            cNorm.nombres,
                            cNorm.apellidos,
                            c.nacionalidad || null,
                            c.parentesco_id || 1,
                            c.parentesco || c.parentesco_nombre || 'Madre',
                            c.parentesco_otro || null,
                            c.tipo_documento_id || null,
                            c.tipo_documento || c.tipo_documento_nombre || 'Cédula',
                            c.prefijo_documento || null,
                            c.numero_documento || null,
                            c.telefono_principal || 'N/A',
                            c.telefono_secundario || null,
                            c.telefono_adicional || null,
                            c.correo_electronico || null,
                            c.red_social || null,
                            audit.audit_usu_id,
                            audit.audit_ip,
                            audit.audit_dep_id
                        ]
                    );
                }
            }
        }

        // Insertar nacionalidades si vienen con IDs numéricos
        if (Array.isArray(nacionalidades) && nacionalidades.length > 0) {
            for (const nacId of nacionalidades) {
                if (typeof nacId === 'number' || /^\d+$/.test(String(nacId))) {
                    await connection.query(
                        `INSERT INTO paciente_nacionalidad (
                            paciente_id,
                            nacionalidad_id,
                            audit_usu_id,
                            audit_ip,
                            audit_dep_id
                        ) VALUES (?, ?, ?, ?, ?)`,
                        [pacienteId, Number(nacId), audit.audit_usu_id, audit.audit_ip, audit.audit_dep_id]
                    );
                }
            }
        }

        // Crear automáticamente la solicitud clínica inicial para el paciente
        const [solResult] = await connection.query(
            `INSERT INTO registro_solicitud (
                paciente_id,
                centro_salud_id,
                tipo_operacion_id,
                fecha_solicitud,
                estatus,
                observacion_general,
                audit_usu_id,
                audit_ip,
                audit_dep_id
            ) VALUES (?, 4, 1, CURDATE(), 'Pendiente', 'Solicitud inicial de atención médica pediátrica', ?, ?, ?)`,
            [
                pacienteId,
                audit.audit_usu_id,
                audit.audit_ip,
                audit.audit_dep_id
            ]
        );

        // Si Información de Salud (rol_id = 3) actualiza los datos del paciente, marcar actualizado_info_salud = 1
        if (Number(req.usuario?.rol_id) === 3 || req.body?.marcar_actualizado_info_salud) {
            await connection.query(
                `UPDATE registro_solicitud
                 SET actualizado_info_salud = 1,
                     fecha_actualizacion_info_salud = NOW(),
                     audit_usu_id = ?,
                     audit_ip = ?,
                     audit_dep_id = ?
                 WHERE paciente_id = ?`,
                [audit.audit_usu_id, audit.audit_ip, audit.audit_dep_id, id]
            );
        }

        await connection.commit();

        res.status(201).json({
            status: 'success',
            message: 'Paciente registrado exitosamente en el sistema pediátrico',
            id: pacienteId,
            numero_historia_clinica: hcil,
            solicitud_id: solResult.insertId
        });
    } catch (error) {
        await connection.rollback();
        console.error('Error al registrar paciente:', error);
        res.status(500).json({ status: 'error', message: 'Error interno al registrar paciente', error: error.message });
    } finally {
        connection.release();
    }
};

/**
 * Actualizar datos administrativos de un paciente
 */
const updatePaciente = async (req, res) => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        const { id } = req.params;
        const audit = req.audit || { audit_usu_id: '1', audit_ip: '127.0.0.1', audit_dep_id: '1' };

        // Verificar existencia
        const [existe] = await connection.query('SELECT id, numero_historia_clinica FROM paciente WHERE id = ?', [id]);
        if (existe.length === 0) {
            await connection.rollback();
            return res.status(404).json({ status: 'error', message: 'Paciente no encontrado' });
        }

        const {
            tipo_documento_id,
            tipo_documento,
            prefijo_documento,
            numero_documento,
            es_cedula_madre,
            cedula_madre_prefijo,
            cedula_madre_numero,
            numero_hijo,
            primer_nombre,
            segundo_nombre,
            primer_apellido,
            segundo_apellido,
            fecha_nacimiento,
            edad_informada,
            unidad_edad_informada,
            sexo_id,
            sexo,
            pais_nacimiento_id,
            pais_nacimiento,
            estado_nacimiento_id,
            estado_nacimiento,
            municipio_nacimiento_id,
            municipio_nacimiento,
            parroquia_nacimiento_id,
            parroquia_nacimiento,
            ciudad_nacimiento_id,
            ciudad_nacimiento,
            lugar_nacimiento_otro,
            pais_residencia_id,
            pais_residencia,
            estado_residencia_id,
            estado_residencia,
            municipio_residencia_id,
            municipio_residencia,
            parroquia_residencia_id,
            parroquia_residencia,
            ciudad_residencia_id,
            ciudad_residencia,
            urbanizacion_sector,
            calle_avenida,
            casa_edificio,
            punto_referencia,
            direccion_completa,
            idioma_preferido_id,
            idioma_preferido,
            requiere_interprete,
            idioma_interprete_id,
            idioma_interprete,
            idioma_interprete_otro,
            etnia_id,
            etnias,
            etnia_otro,
            nacionalidades,
            otros_idiomas,
            // Contactos
            contactos = [],
            contacto_primer_nombre,
            contacto_segundo_nombre,
            contacto_primer_apellido,
            contacto_segundo_apellido,
            contacto_nombres,
            contacto_apellidos,
            contacto_nacionalidad,
            contacto_parentesco,
            contacto_parentesco_otro,
            contacto_tipo_documento,
            contacto_prefijo_documento,
            contacto_numero_documento,
            contacto_telefono_principal,
            contacto_telefono_secundario,
            contacto_telefono_adicional,
            contacto_correo_electronico,
            contacto_red_social
        } = req.body;

        // 1. Validar duplicidad de documento propio si se actualiza el número de cédula o pasaporte
        if (numero_documento && String(numero_documento).trim() !== '') {
            const numDocLimpio = String(numero_documento).trim();
            const [duplicadoDoc] = await connection.query(
                'SELECT id, primer_nombre, primer_apellido, numero_historia_clinica FROM paciente WHERE numero_documento = ? AND id != ?',
                [numDocLimpio, id]
            );
            if (duplicadoDoc.length > 0) {
                await connection.rollback();
                return res.status(400).json({
                    status: 'error',
                    message: `Ya existe otro paciente registrado con el número de cédula/documento ${numDocLimpio} (${duplicadoDoc[0].primer_nombre} ${duplicadoDoc[0].primer_apellido} - HCIL: ${duplicadoDoc[0].numero_historia_clinica})`
                });
            }
        }

        // 2. Validar formato y duplicidad de cédula materna/padre/representante y número de hijo si aplica
        const tipoDocStr = String(tipo_documento || '').toLowerCase();
        const esNoPoseeDoc = tipoDocStr === 'no_posee' || tipoDocStr === 'no cédulado' || tipoDocStr === 'no cedulado' || tipo_documento_id === 3 || es_cedula_madre;
        let cedulaMadreLimpia = cedula_madre_numero !== undefined && cedula_madre_numero !== null
            ? String(cedula_madre_numero).trim().replace(/\D/g, '')
            : undefined;
        const prefijoMadreLimpio = cedula_madre_prefijo !== undefined && cedula_madre_prefijo !== null
            ? (String(cedula_madre_prefijo).trim().toUpperCase() === 'E' ? 'E' : 'V')
            : undefined;

        if (esNoPoseeDoc && cedulaMadreLimpia) {
            if (cedulaMadreLimpia.length < 5 || cedulaMadreLimpia.length > 8) {
                await connection.rollback();
                return res.status(400).json({
                    status: 'error',
                    message: 'La cédula de Madre / Padre / Representante debe contener entre 5 y 8 dígitos numéricos.'
                });
            }
            if (numero_hijo) {
                const prefijoCheck = prefijoMadreLimpio || 'V';
                const [duplicadoMaterno] = await connection.query(
                    `SELECT id, primer_nombre, primer_apellido, numero_historia_clinica 
                     FROM paciente 
                     WHERE cedula_madre_numero = ? AND numero_hijo = ? AND (cedula_madre_prefijo = ? OR cedula_madre_prefijo IS NULL) AND id != ?`,
                    [cedulaMadreLimpia, numero_hijo, prefijoCheck, id]
                );
                if (duplicadoMaterno.length > 0) {
                    await connection.rollback();
                    return res.status(400).json({
                        status: 'error',
                        message: `Ya existe otro registro con la Cédula de Madre/Padre/Representante ${prefijoCheck}-${cedulaMadreLimpia} y el Hijo N° ${numero_hijo} (${duplicadoMaterno[0].primer_nombre} ${duplicadoMaterno[0].primer_apellido} - HCIL: ${duplicadoMaterno[0].numero_historia_clinica})`
                    });
                }
            }
        }

        // 2b. Recalcular y validar HCIL si se modificó la identificación (Slide 9)
        let nuevoHcil = existe[0].numero_historia_clinica;
        const cambiaIdentidad = tipo_documento !== undefined || numero_documento !== undefined || cedula_madre_numero !== undefined || cedula_madre_prefijo !== undefined || numero_hijo !== undefined;
        if (cambiaIdentidad) {
            const candidatoHcil = derivarCodigoHCIL({
                tipo_documento,
                tipo_documento_id,
                numero_documento: esNoPoseeDoc ? null : numero_documento,
                es_cedula_madre: esNoPoseeDoc ? 1 : 0,
                cedula_madre_prefijo: prefijoMadreLimpio || 'V',
                cedula_madre_numero: cedulaMadreLimpia || null,
                numero_hijo: numero_hijo || 1
            });
            if (candidatoHcil && (numero_documento || (esNoPoseeDoc && cedulaMadreLimpia && numero_hijo))) {
                const [dupHcil] = await connection.query(
                    'SELECT id, primer_nombre, primer_apellido FROM paciente WHERE numero_historia_clinica = ? AND id != ? LIMIT 1',
                    [candidatoHcil, id]
                );
                if (dupHcil.length > 0) {
                    await connection.rollback();
                    return res.status(400).json({
                        status: 'error',
                        message: `El número de historia clínica HCIL (${candidatoHcil}) ya pertenece a otro paciente (${dupHcil[0].primer_nombre} ${dupHcil[0].primer_apellido}).`
                    });
                }
                nuevoHcil = candidatoHcil;
            }
        }

        const strNac = nacionalidades !== undefined ? (Array.isArray(nacionalidades) ? JSON.stringify(nacionalidades) : nacionalidades) : undefined;
        const strOtrosIdiomas = otros_idiomas !== undefined ? (Array.isArray(otros_idiomas) ? JSON.stringify(otros_idiomas) : otros_idiomas) : undefined;
        const strEtnias = etnias !== undefined ? (Array.isArray(etnias) ? JSON.stringify(etnias) : etnias) : undefined;

        const c0Upd = Array.isArray(contactos) && contactos.length > 0 ? contactos[0] : {};
        const normContactoUpd = normalizarNombreContacto({
            primer_nombre: contacto_primer_nombre ?? c0Upd.primer_nombre,
            segundo_nombre: contacto_segundo_nombre ?? c0Upd.segundo_nombre,
            primer_apellido: contacto_primer_apellido ?? c0Upd.primer_apellido,
            segundo_apellido: contacto_segundo_apellido ?? c0Upd.segundo_apellido,
            nombres: contacto_nombres ?? c0Upd.nombres,
            apellidos: contacto_apellidos ?? c0Upd.apellidos
        });
        let finalContactoPrimerNombre = normContactoUpd.primer_nombre;
        let finalContactoSegundoNombre = normContactoUpd.segundo_nombre;
        let finalContactoPrimerApellido = normContactoUpd.primer_apellido;
        let finalContactoSegundoApellido = normContactoUpd.segundo_apellido;
        let finalContactoNombres = normContactoUpd.nombres;
        let finalContactoApellidos = normContactoUpd.apellidos;
        let finalContactoNacionalidad = contacto_nacionalidad;
        let finalContactoParentesco = contacto_parentesco;
        let finalContactoParentescoOtro = contacto_parentesco_otro;
        let finalContactoTipoDoc = contacto_tipo_documento;
        let finalContactoPrefijoDoc = contacto_prefijo_documento;
        let finalContactoNumDoc = contacto_numero_documento;
        let finalContactoTelPrinc = contacto_telefono_principal;
        let finalContactoTelSec = contacto_telefono_secundario;
        let finalContactoTelAdic = contacto_telefono_adicional;
        let finalContactoEmail = contacto_correo_electronico;
        let finalContactoRedSocial = contacto_red_social;

        let listaContactos = Array.isArray(contactos) ? [...contactos] : [];
        if (listaContactos.length > 0) {
            const c0 = listaContactos[0];
            if (!finalContactoNombres) finalContactoNombres = c0.nombres;
            if (!finalContactoApellidos) finalContactoApellidos = c0.apellidos;
            if (!finalContactoNacionalidad) finalContactoNacionalidad = c0.nacionalidad;
            if (!finalContactoParentesco) finalContactoParentesco = c0.parentesco || c0.parentesco_nombre;
            if (!finalContactoParentescoOtro) finalContactoParentescoOtro = c0.parentesco_otro;
            if (!finalContactoTipoDoc) finalContactoTipoDoc = c0.tipo_documento || c0.tipo_documento_nombre;
            if (!finalContactoPrefijoDoc) finalContactoPrefijoDoc = c0.prefijo_documento;
            if (!finalContactoNumDoc) finalContactoNumDoc = c0.numero_documento;
            if (!finalContactoTelPrinc) finalContactoTelPrinc = c0.telefono_principal;
            if (!finalContactoTelSec) finalContactoTelSec = c0.telefono_secundario;
            if (!finalContactoTelAdic) finalContactoTelAdic = c0.telefono_adicional;
            if (!finalContactoEmail) finalContactoEmail = c0.correo_electronico;
            if (!finalContactoRedSocial) finalContactoRedSocial = c0.red_social;
        }

        let finalSexoId = sexo_id;
        if (!finalSexoId && sexo) {
            if (String(sexo).toLowerCase().includes('masc')) finalSexoId = 13;
            else if (String(sexo).toLowerCase().includes('fem')) finalSexoId = 14;
        } else if (finalSexoId == 1) {
            finalSexoId = 14;
        } else if (finalSexoId == 2) {
            finalSexoId = 13;
        }

        const tdUpdLow = String(tipo_documento || '').trim().toLowerCase();
        let finalTipoDocId = tipo_documento_id;
        if (tdUpdLow === 'cedula' || (!tipo_documento && finalTipoDocId === 1)) {
            finalTipoDocId = 10;
        } else if (tdUpdLow === 'pasaporte' || (!tipo_documento && finalTipoDocId === 2)) {
            finalTipoDocId = 11;
        } else if (tdUpdLow === 'no_posee' || (!tipo_documento && finalTipoDocId === 3)) {
            finalTipoDocId = 12;
        }

        const updateResidencia = pais_residencia !== undefined;
        const esVenezuelaRes = updateResidencia
            ? (!pais_residencia || String(pais_residencia).trim().toLowerCase() === 'venezuela')
            : null;

        let finalPaisResId = pais_residencia_id !== undefined ? (pais_residencia_id || null) : null;
        let finalPaisRes = pais_residencia !== undefined ? (pais_residencia || 'Venezuela') : null;
        let finalEstadoResId = estado_residencia_id !== undefined ? (estado_residencia_id || null) : null;
        let finalEstadoRes = estado_residencia !== undefined ? (estado_residencia || null) : null;
        let finalMunicipioResId = municipio_residencia_id !== undefined ? (municipio_residencia_id || null) : null;
        let finalMunicipioRes = municipio_residencia !== undefined ? (municipio_residencia || null) : null;
        let finalParroquiaResId = parroquia_residencia_id !== undefined ? (parroquia_residencia_id || null) : null;
        let finalParroquiaRes = parroquia_residencia !== undefined ? (parroquia_residencia || null) : null;
        let finalCiudadResId = ciudad_residencia_id !== undefined ? (ciudad_residencia_id || null) : null;
        let finalCiudadRes = ciudad_residencia !== undefined ? (ciudad_residencia || null) : null;

        if (esVenezuelaRes === true) {
            finalCiudadResId = null;
            finalCiudadRes = null;
        } else if (esVenezuelaRes === false) {
            finalParroquiaResId = null;
            finalParroquiaRes = null;
        }

        await connection.query(
            `UPDATE paciente SET
                numero_historia_clinica = COALESCE(?, numero_historia_clinica),
                tipo_documento_id = COALESCE(?, tipo_documento_id),
                tipo_documento = COALESCE(?, tipo_documento),
                prefijo_documento = COALESCE(?, prefijo_documento),
                numero_documento = CASE WHEN ? = 1 THEN ? ELSE COALESCE(?, numero_documento) END,
                es_cedula_madre = COALESCE(?, es_cedula_madre),
                cedula_madre_prefijo = COALESCE(?, cedula_madre_prefijo),
                cedula_madre_numero = COALESCE(?, cedula_madre_numero),
                numero_hijo = COALESCE(?, numero_hijo),
                primer_nombre = COALESCE(?, primer_nombre),
                segundo_nombre = COALESCE(?, segundo_nombre),
                primer_apellido = COALESCE(?, primer_apellido),
                segundo_apellido = COALESCE(?, segundo_apellido),
                fecha_nacimiento = COALESCE(?, fecha_nacimiento),
                edad_informada = COALESCE(?, edad_informada),
                unidad_edad_informada = COALESCE(?, unidad_edad_informada),
                sexo_id = COALESCE(?, sexo_id),
                sexo = COALESCE(?, sexo),
                nacionalidades = COALESCE(?, nacionalidades),
                pais_nacimiento_id = COALESCE(?, pais_nacimiento_id),
                pais_nacimiento = COALESCE(?, pais_nacimiento),
                estado_nacimiento_id = COALESCE(?, estado_nacimiento_id),
                estado_nacimiento = COALESCE(?, estado_nacimiento),
                municipio_nacimiento_id = COALESCE(?, municipio_nacimiento_id),
                municipio_nacimiento = COALESCE(?, municipio_nacimiento),
                parroquia_nacimiento_id = COALESCE(?, parroquia_nacimiento_id),
                parroquia_nacimiento = COALESCE(?, parroquia_nacimiento),
                ciudad_nacimiento_id = COALESCE(?, ciudad_nacimiento_id),
                ciudad_nacimiento = COALESCE(?, ciudad_nacimiento),
                lugar_nacimiento_otro = COALESCE(?, lugar_nacimiento_otro),
                pais_residencia_id = CASE WHEN ? = 1 THEN ? ELSE pais_residencia_id END,
                pais_residencia = CASE WHEN ? = 1 THEN ? ELSE pais_residencia END,
                estado_residencia_id = CASE WHEN ? = 1 THEN ? ELSE estado_residencia_id END,
                estado_residencia = CASE WHEN ? = 1 THEN ? ELSE estado_residencia END,
                municipio_residencia_id = CASE WHEN ? = 1 THEN ? ELSE municipio_residencia_id END,
                municipio_residencia = CASE WHEN ? = 1 THEN ? ELSE municipio_residencia END,
                parroquia_residencia_id = CASE WHEN ? = 1 THEN ? ELSE parroquia_residencia_id END,
                parroquia_residencia = CASE WHEN ? = 1 THEN ? ELSE parroquia_residencia END,
                ciudad_residencia_id = CASE WHEN ? = 1 THEN ? ELSE ciudad_residencia_id END,
                ciudad_residencia = CASE WHEN ? = 1 THEN ? ELSE ciudad_residencia END,
                urbanizacion_sector = COALESCE(?, urbanizacion_sector),
                calle_avenida = COALESCE(?, calle_avenida),
                casa_edificio = COALESCE(?, casa_edificio),
                punto_referencia = COALESCE(?, punto_referencia),
                direccion_completa = COALESCE(?, direccion_completa),
                idioma_preferido_id = COALESCE(?, idioma_preferido_id),
                idioma_preferido = COALESCE(?, idioma_preferido),
                otros_idiomas = COALESCE(?, otros_idiomas),
                requiere_interprete = COALESCE(?, requiere_interprete),
                idioma_interprete_id = COALESCE(?, idioma_interprete_id),
                idioma_interprete = COALESCE(?, idioma_interprete),
                idioma_interprete_otro = COALESCE(?, idioma_interprete_otro),
                etnia_id = COALESCE(?, etnia_id),
                etnias = COALESCE(?, etnias),
                etnia_otro = COALESCE(?, etnia_otro),
                contacto_primer_nombre = COALESCE(?, contacto_primer_nombre),
                contacto_segundo_nombre = CASE WHEN ? = 1 THEN ? ELSE contacto_segundo_nombre END,
                contacto_primer_apellido = COALESCE(?, contacto_primer_apellido),
                contacto_segundo_apellido = CASE WHEN ? = 1 THEN ? ELSE contacto_segundo_apellido END,
                contacto_nombres = COALESCE(?, contacto_nombres),
                contacto_apellidos = COALESCE(?, contacto_apellidos),
                contacto_nacionalidad = COALESCE(?, contacto_nacionalidad),
                contacto_parentesco = COALESCE(?, contacto_parentesco),
                contacto_parentesco_otro = COALESCE(?, contacto_parentesco_otro),
                contacto_tipo_documento = COALESCE(?, contacto_tipo_documento),
                contacto_prefijo_documento = COALESCE(?, contacto_prefijo_documento),
                contacto_numero_documento = COALESCE(?, contacto_numero_documento),
                contacto_telefono_principal = COALESCE(?, contacto_telefono_principal),
                contacto_telefono_secundario = COALESCE(?, contacto_telefono_secundario),
                contacto_telefono_adicional = COALESCE(?, contacto_telefono_adicional),
                contacto_correo_electronico = COALESCE(?, contacto_correo_electronico),
                contacto_red_social = COALESCE(?, contacto_red_social),
                audit_usu_id = ?,
                audit_ip = ?,
                audit_dep_id = ?
             WHERE id = ?`,
            [
                nuevoHcil || null,
                finalTipoDocId !== undefined ? finalTipoDocId : null,
                tipo_documento !== undefined ? tipo_documento : null,
                prefijo_documento !== undefined ? prefijo_documento : null,
                esNoPoseeDoc ? 1 : 0,
                esNoPoseeDoc ? null : (numero_documento !== undefined ? numero_documento : null),
                numero_documento !== undefined ? numero_documento : null,
                esNoPoseeDoc ? 1 : (es_cedula_madre !== undefined ? (es_cedula_madre ? 1 : 0) : null),
                prefijoMadreLimpio !== undefined ? prefijoMadreLimpio : null,
                cedulaMadreLimpia !== undefined ? (cedulaMadreLimpia || null) : null,
                numero_hijo !== undefined ? numero_hijo : null,
                primer_nombre !== undefined ? primer_nombre : null,
                segundo_nombre !== undefined ? segundo_nombre : null,
                primer_apellido !== undefined ? primer_apellido : null,
                segundo_apellido !== undefined ? segundo_apellido : null,
                fecha_nacimiento !== undefined ? fecha_nacimiento : null,
                edad_informada !== undefined ? edad_informada : null,
                unidad_edad_informada !== undefined ? unidad_edad_informada : null,
                finalSexoId !== undefined ? finalSexoId : null,
                sexo !== undefined ? sexo : null,
                strNac !== undefined ? strNac : null,
                pais_nacimiento_id !== undefined ? pais_nacimiento_id : null,
                pais_nacimiento !== undefined ? pais_nacimiento : null,
                estado_nacimiento_id !== undefined ? estado_nacimiento_id : null,
                estado_nacimiento !== undefined ? estado_nacimiento : null,
                municipio_nacimiento_id !== undefined ? municipio_nacimiento_id : null,
                municipio_nacimiento !== undefined ? municipio_nacimiento : null,
                parroquia_nacimiento_id !== undefined ? parroquia_nacimiento_id : null,
                parroquia_nacimiento !== undefined ? parroquia_nacimiento : null,
                ciudad_nacimiento_id !== undefined ? ciudad_nacimiento_id : null,
                ciudad_nacimiento !== undefined ? ciudad_nacimiento : null,
                lugar_nacimiento_otro !== undefined ? lugar_nacimiento_otro : null,
                updateResidencia ? 1 : 0,
                finalPaisResId,
                updateResidencia ? 1 : 0,
                finalPaisRes,
                updateResidencia ? 1 : 0,
                finalEstadoResId,
                updateResidencia ? 1 : 0,
                finalEstadoRes,
                updateResidencia ? 1 : 0,
                finalMunicipioResId,
                updateResidencia ? 1 : 0,
                finalMunicipioRes,
                updateResidencia ? 1 : 0,
                finalParroquiaResId,
                updateResidencia ? 1 : 0,
                finalParroquiaRes,
                updateResidencia ? 1 : 0,
                finalCiudadResId,
                updateResidencia ? 1 : 0,
                finalCiudadRes,
                urbanizacion_sector !== undefined ? urbanizacion_sector : null,
                calle_avenida !== undefined ? calle_avenida : null,
                casa_edificio !== undefined ? casa_edificio : null,
                punto_referencia !== undefined ? punto_referencia : null,
                direccion_completa !== undefined ? direccion_completa : null,
                idioma_preferido_id !== undefined ? idioma_preferido_id : null,
                idioma_preferido !== undefined ? idioma_preferido : null,
                strOtrosIdiomas !== undefined ? strOtrosIdiomas : null,
                requiere_interprete !== undefined ? requiere_interprete : null,
                idioma_interprete_id !== undefined ? idioma_interprete_id : null,
                idioma_interprete !== undefined ? idioma_interprete : null,
                idioma_interprete_otro !== undefined ? idioma_interprete_otro : null,
                etnia_id !== undefined ? etnia_id : null,
                etnias !== undefined ? strEtnias : null,
                etnia_otro !== undefined ? etnia_otro : null,
                finalContactoPrimerNombre !== undefined ? finalContactoPrimerNombre : null,
                (contacto_primer_nombre !== undefined || c0Upd.primer_nombre !== undefined) ? 1 : 0,
                finalContactoSegundoNombre !== undefined ? finalContactoSegundoNombre : null,
                finalContactoPrimerApellido !== undefined ? finalContactoPrimerApellido : null,
                (contacto_primer_apellido !== undefined || c0Upd.primer_apellido !== undefined) ? 1 : 0,
                finalContactoSegundoApellido !== undefined ? finalContactoSegundoApellido : null,
                finalContactoNombres !== undefined ? finalContactoNombres : null,
                finalContactoApellidos !== undefined ? finalContactoApellidos : null,
                finalContactoNacionalidad !== undefined ? finalContactoNacionalidad : null,
                finalContactoParentesco !== undefined ? finalContactoParentesco : null,
                finalContactoParentescoOtro !== undefined ? finalContactoParentescoOtro : null,
                finalContactoTipoDoc !== undefined ? finalContactoTipoDoc : null,
                finalContactoPrefijoDoc !== undefined ? finalContactoPrefijoDoc : null,
                finalContactoNumDoc !== undefined ? finalContactoNumDoc : null,
                finalContactoTelPrinc !== undefined ? finalContactoTelPrinc : null,
                finalContactoTelSec !== undefined ? finalContactoTelSec : null,
                finalContactoTelAdic !== undefined ? finalContactoTelAdic : null,
                finalContactoEmail !== undefined ? finalContactoEmail : null,
                finalContactoRedSocial !== undefined ? finalContactoRedSocial : null,
                audit.audit_usu_id,
                audit.audit_ip,
                audit.audit_dep_id,
                id
            ]
        );

        // Si se actualizan contactos en paciente_contacto_responsable
        if (listaContactos.length > 0 || finalContactoNombres) {
            const [contExistentes] = await connection.query(
                'SELECT id FROM paciente_contacto_responsable WHERE paciente_id = ? AND estatus = 1 ORDER BY id ASC LIMIT 1',
                [id]
            );

            const cData = listaContactos[0] || {
                primer_nombre: finalContactoPrimerNombre,
                segundo_nombre: finalContactoSegundoNombre,
                primer_apellido: finalContactoPrimerApellido,
                segundo_apellido: finalContactoSegundoApellido,
                nombres: finalContactoNombres,
                apellidos: finalContactoApellidos,
                nacionalidad: finalContactoNacionalidad,
                parentesco: finalContactoParentesco || 'Madre',
                parentesco_otro: finalContactoParentescoOtro,
                tipo_documento: finalContactoTipoDoc || 'Cédula',
                prefijo_documento: finalContactoPrefijoDoc || 'V',
                numero_documento: finalContactoNumDoc,
                telefono_principal: finalContactoTelPrinc || 'N/A',
                telefono_secundario: finalContactoTelSec,
                telefono_adicional: finalContactoTelAdic,
                correo_electronico: finalContactoEmail,
                red_social: finalContactoRedSocial
            };
            const cDataNorm = normalizarNombreContacto(cData);
            const hasExplicitSplitC0 = cData.primer_nombre !== undefined || contacto_primer_nombre !== undefined;

            if (contExistentes.length > 0) {
                await connection.query(
                    `UPDATE paciente_contacto_responsable SET
                        primer_nombre = COALESCE(?, primer_nombre),
                        segundo_nombre = CASE WHEN ? = 1 THEN ? ELSE segundo_nombre END,
                        primer_apellido = COALESCE(?, primer_apellido),
                        segundo_apellido = CASE WHEN ? = 1 THEN ? ELSE segundo_apellido END,
                        nombres = COALESCE(?, nombres),
                        apellidos = COALESCE(?, apellidos),
                        nacionalidad = COALESCE(?, nacionalidad),
                        parentesco = COALESCE(?, parentesco),
                        parentesco_otro = COALESCE(?, parentesco_otro),
                        tipo_documento = COALESCE(?, tipo_documento),
                        prefijo_documento = COALESCE(?, prefijo_documento),
                        numero_documento = COALESCE(?, numero_documento),
                        telefono_principal = COALESCE(?, telefono_principal),
                        telefono_secundario = COALESCE(?, telefono_secundario),
                        telefono_adicional = COALESCE(?, telefono_adicional),
                        correo_electronico = COALESCE(?, correo_electronico),
                        red_social = COALESCE(?, red_social),
                        audit_usu_id = ?,
                        audit_ip = ?,
                        audit_dep_id = ?
                    WHERE id = ?`,
                    [
                        cDataNorm.primer_nombre || null,
                        hasExplicitSplitC0 ? 1 : 0,
                        cDataNorm.segundo_nombre || null,
                        cDataNorm.primer_apellido || null,
                        (cData.primer_apellido !== undefined || contacto_primer_apellido !== undefined) ? 1 : 0,
                        cDataNorm.segundo_apellido || null,
                        cDataNorm.nombres || null,
                        cDataNorm.apellidos || null,
                        cData.nacionalidad || null,
                        cData.parentesco || cData.parentesco_nombre || null,
                        cData.parentesco_otro || null,
                        cData.tipo_documento || cData.tipo_documento_nombre || null,
                        cData.prefijo_documento || null,
                        cData.numero_documento || null,
                        cData.telefono_principal || null,
                        cData.telefono_secundario || null,
                        cData.telefono_adicional || null,
                        cData.correo_electronico || null,
                        cData.red_social || null,
                        audit.audit_usu_id,
                        audit.audit_ip,
                        audit.audit_dep_id,
                        contExistentes[0].id
                    ]
                );
            } else if (cDataNorm.nombres && cDataNorm.apellidos) {
                await connection.query(
                    `INSERT INTO paciente_contacto_responsable (
                        paciente_id,
                        primer_nombre,
                        segundo_nombre,
                        primer_apellido,
                        segundo_apellido,
                        nombres,
                        apellidos,
                        nacionalidad,
                        parentesco_id,
                        parentesco,
                        parentesco_otro,
                        tipo_documento_id,
                        tipo_documento,
                        prefijo_documento,
                        numero_documento,
                        telefono_principal,
                        telefono_secundario,
                        telefono_adicional,
                        correo_electronico,
                        red_social,
                        audit_usu_id,
                        audit_ip,
                        audit_dep_id
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        id,
                        cDataNorm.primer_nombre,
                        cDataNorm.segundo_nombre,
                        cDataNorm.primer_apellido,
                        cDataNorm.segundo_apellido,
                        cDataNorm.nombres,
                        cDataNorm.apellidos,
                        cData.nacionalidad || null,
                        cData.parentesco || cData.parentesco_nombre || 'Madre',
                        cData.parentesco_otro || null,
                        cData.tipo_documento_id || null,
                        cData.tipo_documento || cData.tipo_documento_nombre || 'Cédula',
                        cData.prefijo_documento || null,
                        cData.numero_documento || null,
                        cData.telefono_principal || 'N/A',
                        cData.telefono_secundario || null,
                        cData.telefono_adicional || null,
                        cData.correo_electronico || null,
                        cData.red_social || null,
                        audit.audit_usu_id,
                        audit.audit_ip,
                        audit.audit_dep_id
                    ]
                );
            }
        }

        // Si se actualizan nacionalidades
        if (Array.isArray(nacionalidades)) {
            await connection.query('DELETE FROM paciente_nacionalidad WHERE paciente_id = ?', [id]);
            for (const nacId of nacionalidades) {
                if (typeof nacId === 'number' || /^\d+$/.test(String(nacId))) {
                    await connection.query(
                        `INSERT INTO paciente_nacionalidad (
                            paciente_id,
                            nacionalidad_id,
                            audit_usu_id,
                            audit_ip,
                            audit_dep_id
                        ) VALUES (?, ?, ?, ?, ?)`,
                        [id, Number(nacId), audit.audit_usu_id, audit.audit_ip, audit.audit_dep_id]
                    );
                }
            }
        }

        // Si Información de Salud (rol_id = 3) actualiza los datos del paciente, marcar actualizado_info_salud = 1
        if (Number(req.usuario?.rol_id) === 3 || req.body?.marcar_actualizado_info_salud) {
            await connection.query(
                `UPDATE registro_solicitud
                 SET actualizado_info_salud = 1,
                     fecha_actualizacion_info_salud = NOW(),
                     audit_usu_id = ?,
                     audit_ip = ?,
                     audit_dep_id = ?
                 WHERE paciente_id = ?`,
                [audit.audit_usu_id, audit.audit_ip, audit.audit_dep_id, id]
            );
        }

        await connection.commit();

        res.json({
            status: 'success',
            message: 'Datos del paciente actualizados exitosamente',
            id,
            numero_historia_clinica: nuevoHcil
        });
    } catch (error) {
        await connection.rollback();
        console.error('Error al actualizar paciente:', error);
        res.status(500).json({ status: 'error', message: 'Error interno al actualizar datos', error: error.message });
    } finally {
        connection.release();
    }
};

/**
 * Agregar contacto responsable a un paciente
 */
const addContacto = async (req, res) => {
    try {
        const { id } = req.params;
        const audit = req.audit || { audit_usu_id: '1', audit_ip: '127.0.0.1', audit_dep_id: '1' };
        const {
            primer_nombre,
            segundo_nombre,
            primer_apellido,
            segundo_apellido,
            nombres,
            apellidos,
            parentesco_id,
            parentesco_otro,
            tipo_documento_id,
            numero_documento,
            telefono_principal,
            telefono_secundario,
            telefono_adicional,
            correo_electronico,
            red_social
        } = req.body;

        const normAdd = normalizarNombreContacto({ primer_nombre, segundo_nombre, primer_apellido, segundo_apellido, nombres, apellidos });

        if (!normAdd.nombres || !normAdd.apellidos || !telefono_principal) {
            return res.status(400).json({ 
                status: 'error', 
                message: 'Primer nombre, primer apellido y teléfono principal son obligatorios' 
            });
        }

        const [result] = await db.query(
            `INSERT INTO paciente_contacto_responsable (
                paciente_id,
                primer_nombre,
                segundo_nombre,
                primer_apellido,
                segundo_apellido,
                nombres,
                apellidos,
                parentesco_id,
                parentesco_otro,
                tipo_documento_id,
                numero_documento,
                telefono_principal,
                telefono_secundario,
                telefono_adicional,
                correo_electronico,
                red_social,
                audit_usu_id,
                audit_ip,
                audit_dep_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                id,
                normAdd.primer_nombre,
                normAdd.segundo_nombre,
                normAdd.primer_apellido,
                normAdd.segundo_apellido,
                normAdd.nombres,
                normAdd.apellidos,
                parentesco_id || 1,
                parentesco_otro || null,
                tipo_documento_id || null,
                numero_documento || null,
                telefono_principal,
                telefono_secundario || null,
                telefono_adicional || null,
                correo_electronico || null,
                red_social || null,
                audit.audit_usu_id,
                audit.audit_ip,
                audit.audit_dep_id
            ]
        );

        res.status(201).json({
            status: 'success',
            message: 'Contacto responsable agregado exitosamente',
            id: result.insertId
        });
    } catch (error) {
        console.error('Error al agregar contacto:', error);
        res.status(500).json({ status: 'error', message: 'Error al agregar contacto responsable', error: error.message });
    }
};

module.exports = {
    getPacientes,
    getPacientePorId,
    createPaciente,
    updatePaciente,
    addContacto
};

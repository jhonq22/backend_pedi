// backend/controllers/epi12Controller.js
// Control Diario de Actividades EPI-12 (Cardiología / Consulta)
// Alimentado y persistido directamente desde registro_solicitud y paciente (sin tabla epi_12_registro)
const db = require('../config/db');
const { formatearEdadCondicional } = require('../helpers/edadHelper');

const toUpperOrNull = (val) => {
  if (val === undefined || val === null) return null;
  const s = String(val).replace(/[\r\n]+/g, ' ').trim();
  return s ? s.toUpperCase() : null;
};

const toBoolInt = (val) => {
  if (val === true || val === 1 || val === '1' || String(val).toLowerCase() === 'true') return 1;
  return 0;
};

const toDateOnly = (val) => {
  if (!val) return null;
  const s = String(val).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
};

const getGeneroLetra = (sexo) => {
  const s = String(sexo || '').trim().toUpperCase();
  if (s.startsWith('F')) return 'F';
  if (s.startsWith('M')) return 'M';
  return '—';
};

const baseSelect = `
  SELECT
    rs.id,
    rs.id AS registro_solicitud_id,
    rs.paciente_id,
    DATE_FORMAT(COALESCE(rs.fecha_cita, rs.fecha_solicitud), '%Y-%m-%d') AS fecha,
    DATE_FORMAT(rs.fecha_cita, '%Y-%m-%d') AS fecha_cita,
    DATE_FORMAT(rs.fecha_solicitud, '%Y-%m-%d') AS fecha_solicitud,
    rs.tipo_cita_id,
    tc.nombre AS tipo_cita_nombre,
    rs.diagnostico_motivo_id,
    COALESCE(
      NULLIF(TRIM(td.nombre), ''),
      NULLIF(TRIM(rs.diagnostico_motivo), ''),
      NULLIF(TRIM(rs.dx_cardiologico_texto), '')
    ) AS diagnostico,
    rs.diagnostico_motivo,
    rs.dx_cardiologico_texto,
    COALESCE(rs.epi_ingreso, 0) AS epi_ingreso,
    COALESCE(rs.epi_programacion, 0) AS epi_programacion,
    CASE
      WHEN COALESCE(rs.epi_primera_vez, 0) = 1 THEN 1
      WHEN COALESCE(rs.epi_sucesiva, 0) = 1 THEN 0
      WHEN rs.tipo_cita_id = 1 THEN 1
      ELSE 0
    END AS epi_primera_vez,
    CASE
      WHEN COALESCE(rs.epi_sucesiva, 0) = 1 THEN 1
      WHEN COALESCE(rs.epi_primera_vez, 0) = 1 THEN 0
      WHEN rs.tipo_cita_id = 2 THEN 1
      ELSE 0
    END AS epi_sucesiva,
    COALESCE(rs.epi_electro, 0) AS epi_electro,
    COALESCE(rs.epi_eco, 0) AS epi_eco,
    COALESCE(
      NULLIF(TRIM(rs.medico_nombre_completo), ''),
      NULLIF(TRIM(rs.pediatra_responsable), '')
    ) AS medico,
    rs.medico_nombre_completo,
    rs.pediatra_responsable,
    rs.medico_adjunto,
    rs.centro_salud_id,
    TRIM(BOTH '\n' FROM TRIM(BOTH '\r' FROM TRIM(
      COALESCE(NULLIF(TRIM(rs.centro_origen_nombre), ''), cs.descripcion)
    ))) AS hospital_referencia,
    rs.observacion_general,
    rs.paciente_edad_referencia,
    rs.estatus,
    rs.fecha_actualizacion,
    p.numero_historia_clinica,
    p.primer_nombre,
    p.segundo_nombre,
    p.primer_apellido,
    p.segundo_apellido,
    CONCAT_WS(' ', p.primer_nombre, p.segundo_nombre, p.primer_apellido, p.segundo_apellido) AS paciente_nombre_completo,
    DATE_FORMAT(p.fecha_nacimiento, '%Y-%m-%d') AS fecha_nacimiento,
    p.edad_informada,
    p.unidad_edad_informada,
    COALESCE(NULLIF(TRIM(p.sexo), ''), s.nombre) AS sexo,
    p.estado_residencia AS lugar_origen,
    p.estado_residencia
  FROM registro_solicitud rs
  INNER JOIN paciente p ON rs.paciente_id = p.id
  LEFT JOIN lista_tipo_general s ON p.sexo_id = s.id AND s.tipo = 'sexo'
  LEFT JOIN lista_tipo_general td ON rs.diagnostico_motivo_id = td.id
  LEFT JOIN lista_tipo_general tc ON rs.tipo_cita_id = tc.id
  LEFT JOIN lista_centro_salud cs ON rs.centro_salud_id = cs.id
`;

const formatRow = (r) => {
  const hcil = String(r.numero_historia_clinica || '').trim().toUpperCase().replace(/^V-?(?=\d)/i, '');
  const nombreCompleto = String(r.paciente_nombre_completo || '').replace(/\s+/g, ' ').trim().toUpperCase();
  const sexoFull = String(r.sexo || '').trim().toUpperCase();
  const edadCalculada = formatearEdadCondicional({
    fecha_nacimiento: r.fecha_nacimiento,
    edad_informada: r.edad_informada,
    unidad_edad_informada: r.unidad_edad_informada,
    paciente_edad_referencia: r.paciente_edad_referencia
  });

  return {
    id: r.id,
    registro_solicitud_id: r.registro_solicitud_id,
    paciente_id: r.paciente_id,
    fecha: r.fecha || '',
    fecha_cita: r.fecha_cita || r.fecha || '',
    fecha_solicitud: r.fecha_solicitud || '',
    numero_historia_clinica: hcil,
    primer_nombre: r.primer_nombre || '',
    segundo_nombre: r.segundo_nombre || '',
    primer_apellido: r.primer_apellido || '',
    segundo_apellido: r.segundo_apellido || '',
    paciente_nombre_completo: nombreCompleto,
    sexo: sexoFull,
    genero_letra: getGeneroLetra(sexoFull),
    fecha_nacimiento: r.fecha_nacimiento || null,
    edad_informada: r.edad_informada,
    unidad_edad_informada: r.unidad_edad_informada,
    paciente_edad_referencia: r.paciente_edad_referencia || '',
    edad_texto: edadCalculada || 'N/D',
    diagnostico_motivo_id: r.diagnostico_motivo_id || null,
    diagnostico: toUpperOrNull(r.diagnostico) || '',
    tipo_cita_id: r.tipo_cita_id || null,
    tipo_cita_nombre: toUpperOrNull(r.tipo_cita_nombre) || '',
    epi_ingreso: Boolean(Number(r.epi_ingreso)),
    epi_programacion: Boolean(Number(r.epi_programacion)),
    epi_primera_vez: Boolean(Number(r.epi_primera_vez)),
    epi_sucesiva: Boolean(Number(r.epi_sucesiva)),
    epi_electro: Boolean(Number(r.epi_electro)),
    epi_eco: Boolean(Number(r.epi_eco)),
    medico: toUpperOrNull(r.medico) || '',
    medico_nombre_completo: toUpperOrNull(r.medico_nombre_completo) || '',
    pediatra_responsable: toUpperOrNull(r.pediatra_responsable) || '',
    medico_adjunto: toUpperOrNull(r.medico_adjunto) || '',
    lugar_origen: toUpperOrNull(r.lugar_origen) || '',
    estado_residencia: toUpperOrNull(r.estado_residencia) || '',
    centro_salud_id: r.centro_salud_id || null,
    hospital_referencia: toUpperOrNull(r.hospital_referencia) || '',
    observacion_general: toUpperOrNull(r.observacion_general) || '',
    estatus: r.estatus || ''
  };
};

/**
 * GET /api/epi12/consulta-diaria (y GET /api/epi12)
 * Lista los registros de Control Diario de Actividades EPI-12 directo desde registro_solicitud + paciente.
 */
const getConsultaDiaria = async (req, res) => {
  try {
    const {
      q,
      fecha,
      fecha_inicio,
      fecha_fin,
      fecha_desde,
      fecha_hasta,
      tipo_actividad,
      paciente_id,
      limit = 500,
      offset = 0
    } = req.query;

    const whereClauses = ['p.estatus = 1'];
    const whereParams = [];

    if (paciente_id) {
      whereClauses.push('rs.paciente_id = ?');
      whereParams.push(Number(paciente_id));
    }

    const fExacta = toDateOnly(fecha);
    const fInicio = toDateOnly(fecha_inicio || fecha_desde);
    const fFin = toDateOnly(fecha_fin || fecha_hasta);

    if (fExacta) {
      whereClauses.push('DATE(COALESCE(rs.fecha_cita, rs.fecha_solicitud)) = ?');
      whereParams.push(fExacta);
    } else {
      if (fInicio) {
        whereClauses.push('DATE(COALESCE(rs.fecha_cita, rs.fecha_solicitud)) >= ?');
        whereParams.push(fInicio);
      }
      if (fFin) {
        whereClauses.push('DATE(COALESCE(rs.fecha_cita, rs.fecha_solicitud)) <= ?');
        whereParams.push(fFin);
      }
    }

    if (tipo_actividad && String(tipo_actividad).trim() !== '') {
      const actKey = String(tipo_actividad).trim().toLowerCase();
      if (actKey === 'epi_ingreso' || actKey === 'i') {
        whereClauses.push('COALESCE(rs.epi_ingreso, 0) = 1');
      } else if (actKey === 'epi_programacion' || actKey === 'pg') {
        whereClauses.push('COALESCE(rs.epi_programacion, 0) = 1');
      } else if (actKey === 'epi_primera_vez' || actKey === 'p') {
        whereClauses.push('(COALESCE(rs.epi_primera_vez, 0) = 1 OR (COALESCE(rs.epi_primera_vez, 0) = 0 AND COALESCE(rs.epi_sucesiva, 0) = 0 AND rs.tipo_cita_id = 1))');
      } else if (actKey === 'epi_sucesiva' || actKey === 's') {
        whereClauses.push('(COALESCE(rs.epi_sucesiva, 0) = 1 OR (COALESCE(rs.epi_primera_vez, 0) = 0 AND COALESCE(rs.epi_sucesiva, 0) = 0 AND rs.tipo_cita_id = 2))');
      } else if (actKey === 'epi_electro' || actKey === 'ec') {
        whereClauses.push('COALESCE(rs.epi_electro, 0) = 1');
      } else if (actKey === 'epi_eco' || actKey === 'e') {
        whereClauses.push('COALESCE(rs.epi_eco, 0) = 1');
      }
    }

    if (q && String(q).trim() !== '') {
      const term = `%${String(q).trim()}%`;
      whereClauses.push(`(
        p.numero_historia_clinica LIKE ? OR
        p.numero_documento LIKE ? OR
        p.cedula_madre_numero LIKE ? OR
        p.primer_nombre LIKE ? OR
        p.primer_apellido LIKE ? OR
        CONCAT_WS(' ', p.primer_nombre, p.segundo_nombre, p.primer_apellido, p.segundo_apellido) LIKE ? OR
        p.estado_residencia LIKE ? OR
        COALESCE(td.nombre, '') LIKE ? OR
        COALESCE(rs.diagnostico_motivo, '') LIKE ? OR
        COALESCE(rs.dx_cardiologico_texto, '') LIKE ? OR
        COALESCE(rs.medico_nombre_completo, '') LIKE ? OR
        COALESCE(rs.pediatra_responsable, '') LIKE ? OR
        COALESCE(rs.medico_adjunto, '') LIKE ? OR
        COALESCE(rs.centro_origen_nombre, cs.descripcion, '') LIKE ? OR
        COALESCE(rs.observacion_general, '') LIKE ?
      )`);
      whereParams.push(
        term, term, term, term, term,
        term, term, term, term, term,
        term, term, term, term, term
      );
    }

    const whereSql = whereClauses.join(' AND ');

    const [rows] = await db.query(
      `${baseSelect}
       WHERE ${whereSql}
       ORDER BY COALESCE(rs.fecha_cita, rs.fecha_solicitud) DESC, rs.id DESC
       LIMIT ? OFFSET ?`,
      [...whereParams, Number(limit), Number(offset)]
    );

    const [totalRows] = await db.query(
      `SELECT COUNT(*) AS total
       FROM registro_solicitud rs
       INNER JOIN paciente p ON rs.paciente_id = p.id
       LEFT JOIN lista_tipo_general td ON rs.diagnostico_motivo_id = td.id
       LEFT JOIN lista_centro_salud cs ON rs.centro_salud_id = cs.id
       WHERE ${whereSql}`,
      whereParams
    );

    return res.json({
      status: 'success',
      total: totalRows[0]?.total || 0,
      limit: Number(limit),
      offset: Number(offset),
      data: rows.map(formatRow)
    });
  } catch (error) {
    console.error('Error al consultar Control Diario EPI-12:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Error interno al consultar Control Diario EPI-12',
      error: error.message
    });
  }
};

/**
 * GET /api/epi12/:id
 */
const getRegistroPorId = async (req, res) => {
  try {
    const { id } = req.params;
    const [rows] = await db.query(`${baseSelect} WHERE rs.id = ? LIMIT 1`, [Number(id)]);
    if (rows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'Registro de solicitud no encontrado.' });
    }
    return res.json({ status: 'success', data: formatRow(rows[0]) });
  } catch (error) {
    console.error('Error al obtener registro EPI-12 por ID:', error);
    return res.status(500).json({ status: 'error', message: 'Error interno al consultar registro', error: error.message });
  }
};

/**
 * Helper transaccional para actualizar una fila de Control Diario EPI-12 directamente en registro_solicitud
 */
const actualizarFilaSolicitudInterno = async (connection, item, audit) => {
  const solId = Number(item?.registro_solicitud_id || item?.id);
  if (!solId || Number.isNaN(solId)) {
    const err = new Error('El identificador de solicitud (registro_solicitud_id) es obligatorio.');
    err.statusCode = 400;
    throw err;
  }

  const [existingRows] = await connection.query(
    'SELECT id FROM registro_solicitud WHERE id = ? LIMIT 1',
    [solId]
  );
  if (existingRows.length === 0) {
    const err = new Error(`La solicitud #${solId} no existe.`);
    err.statusCode = 404;
    throw err;
  }

  const epiIngreso = toBoolInt(item.epi_ingreso);
  const epiProgramacion = toBoolInt(item.epi_programacion);
  let epiPrimeraVez = toBoolInt(item.epi_primera_vez);
  let epiSucesiva = toBoolInt(item.epi_sucesiva);
  const epiElectro = toBoolInt(item.epi_electro);
  const epiEco = toBoolInt(item.epi_eco);

  // Regla de exclusión mutua entre P (Primera vez) y S (Sucesiva)
  if (epiPrimeraVez === 1 && epiSucesiva === 1) {
    epiSucesiva = 0;
  }

  // Sincronizar tipo_cita_id con P / S (1 = Cita de primera vez, 2 = Cita Control/Sucesiva)
  let tipoCitaId = null;
  if (epiPrimeraVez === 1) tipoCitaId = 1;
  else if (epiSucesiva === 1) tipoCitaId = 2;

  const medicoAdjunto = item.medico_adjunto !== undefined
    ? toUpperOrNull(item.medico_adjunto)
    : undefined;
  const observacionGeneral = item.observacion_general !== undefined
    ? toUpperOrNull(item.observacion_general)
    : undefined;

  const setClauses = [
    'epi_ingreso = ?',
    'epi_programacion = ?',
    'epi_primera_vez = ?',
    'epi_sucesiva = ?',
    'epi_electro = ?',
    'epi_eco = ?',
    'tipo_cita_id = ?'
  ];
  const params = [
    epiIngreso,
    epiProgramacion,
    epiPrimeraVez,
    epiSucesiva,
    epiElectro,
    epiEco,
    tipoCitaId
  ];

  if (medicoAdjunto !== undefined) {
    setClauses.push('medico_adjunto = ?');
    params.push(medicoAdjunto ? medicoAdjunto.slice(0, 150) : null);
  }

  if (observacionGeneral !== undefined) {
    setClauses.push('observacion_general = ?');
    params.push(observacionGeneral);
  }

  setClauses.push('audit_usu_id = ?', 'audit_ip = ?', 'audit_dep_id = ?');
  params.push(String(audit.auditUsuId), audit.auditIp, String(audit.auditDepId), solId);

  await connection.query(
    `UPDATE registro_solicitud SET ${setClauses.join(', ')} WHERE id = ?`,
    params
  );

  const [updated] = await connection.query(`${baseSelect} WHERE rs.id = ? LIMIT 1`, [solId]);
  return formatRow(updated[0]);
};

/**
 * PUT /api/epi12/:id
 */
const actualizarRegistro = async (req, res) => {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const audit = {
      auditUsuId: Number(req.usuario?.id) || Number(req.audit?.audit_usu_id) || 1,
      auditIp: req.audit?.audit_ip || '127.0.0.1',
      auditDepId: Number(req.audit?.audit_dep_id) || 1
    };
    const payload = { ...req.body, registro_solicitud_id: Number(req.params.id) };
    const saved = await actualizarFilaSolicitudInterno(connection, payload, audit);
    await connection.commit();
    return res.json({
      status: 'success',
      message: 'Control Diario EPI-12 actualizado correctamente.',
      data: saved
    });
  } catch (error) {
    await connection.rollback();
    console.error('Error al actualizar fila EPI-12:', error);
    const status = error.statusCode || 500;
    return res.status(status).json({
      status: 'error',
      message: error.statusCode ? error.message : 'Error interno al actualizar registro EPI-12',
      error: error.message
    });
  } finally {
    connection.release();
  }
};

/**
 * POST /api/epi12/upsert
 */
const upsertRegistro = async (req, res) => {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const audit = {
      auditUsuId: Number(req.usuario?.id) || Number(req.audit?.audit_usu_id) || 1,
      auditIp: req.audit?.audit_ip || '127.0.0.1',
      auditDepId: Number(req.audit?.audit_dep_id) || 1
    };
    const saved = await actualizarFilaSolicitudInterno(connection, req.body, audit);
    await connection.commit();
    return res.json({
      status: 'success',
      message: 'Control Diario EPI-12 guardado correctamente.',
      data: saved
    });
  } catch (error) {
    await connection.rollback();
    console.error('Error en upsert EPI-12:', error);
    const status = error.statusCode || 500;
    return res.status(status).json({
      status: 'error',
      message: error.statusCode ? error.message : 'Error interno al guardar EPI-12',
      error: error.message
    });
  } finally {
    connection.release();
  }
};

/**
 * POST /api/epi12/upsert-lote
 */
const upsertLote = async (req, res) => {
  const connection = await db.getConnection();
  try {
    const items = Array.isArray(req.body?.registros) ? req.body.registros : [];
    if (items.length === 0) {
      return res.status(400).json({ status: 'error', message: 'Debe enviar al menos un registro para guardar.' });
    }
    await connection.beginTransaction();
    const audit = {
      auditUsuId: Number(req.usuario?.id) || Number(req.audit?.audit_usu_id) || 1,
      auditIp: req.audit?.audit_ip || '127.0.0.1',
      auditDepId: Number(req.audit?.audit_dep_id) || 1
    };
    const results = [];
    for (const item of items) {
      const saved = await actualizarFilaSolicitudInterno(connection, item, audit);
      results.push(saved);
    }
    await connection.commit();
    return res.json({
      status: 'success',
      message: `${results.length} registro(s) de Control Diario EPI-12 guardados correctamente.`,
      data: results
    });
  } catch (error) {
    await connection.rollback();
    console.error('Error en upsertLote EPI-12:', error);
    const status = error.statusCode || 500;
    return res.status(status).json({
      status: 'error',
      message: error.statusCode ? error.message : 'Error interno al guardar lote EPI-12',
      error: error.message
    });
  } finally {
    connection.release();
  }
};

const getCatalogos = async (req, res) => {
  try {
    const [centros] = await db.query(
      'SELECT id, descripcion FROM lista_centro_salud WHERE estatus = 1 ORDER BY descripcion ASC'
    );
    const [tiposCita] = await db.query(
      "SELECT id, nombre FROM lista_tipo_general WHERE tipo = 'tipo_cita' AND estatus = 1 ORDER BY id ASC"
    );
    return res.json({
      status: 'success',
      data: {
        centros_salud: centros,
        tipos_cita: tiposCita
      }
    });
  } catch (error) {
    console.error('Error al consultar catálogos EPI-12:', error);
    return res.status(500).json({ status: 'error', message: 'Error interno al consultar catálogos EPI-12' });
  }
};

module.exports = {
  getCatalogos,
  getConsultaDiaria,
  getRegistros: getConsultaDiaria,
  getRegistroPorId,
  actualizarRegistro,
  upsertRegistro,
  upsertLote
};

// backend/controllers/epi12Controller.js
const db = require('../config/db');

const toUpperOrNull = (val) => {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  return s ? s.toUpperCase() : null;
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

const calcularGrupoEtario = (fechaNacimiento, edadInformada, unidadEdad) => {
  let anios = null;
  if (fechaNacimiento) {
    const fn = new Date(fechaNacimiento);
    if (!Number.isNaN(fn.getTime())) {
      const hoy = new Date();
      anios = hoy.getFullYear() - fn.getFullYear();
      const m = hoy.getMonth() - fn.getMonth();
      if (m < 0 || (m === 0 && hoy.getDate() < fn.getDate())) anios--;
    }
  } else if (edadInformada !== undefined && edadInformada !== null && edadInformada !== '') {
    const val = Number(edadInformada);
    const u = String(unidadEdad || '').toUpperCase();
    if (!Number.isNaN(val)) {
      if (u.includes('MES')) anios = val / 12;
      else if (u.includes('DIA') || u.includes('DÍA')) anios = val / 365;
      else anios = val;
    }
  }

  if (anios === null || Number.isNaN(anios)) return 'NO ESPECIFICADO';
  if (anios < 1) return '< 1 AÑO';
  if (anios <= 4) return '1 - 4 AÑOS';
  if (anios <= 9) return '5 - 9 AÑOS';
  if (anios <= 14) return '10 - 14 AÑOS';
  if (anios <= 19) return '15 - 19 AÑOS';
  return '>= 20 AÑOS';
};

const calcularSemanaEpidemiologica = (fechaStr) => {
  const base = fechaStr ? new Date(`${String(fechaStr).slice(0, 10)}T12:00:00Z`) : new Date();
  const d = Number.isNaN(base.getTime()) ? new Date() : base;
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((target - yearStart) / 86400000 + 1) / 7);
  return {
    semana: weekNo,
    anio: target.getUTCFullYear()
  };
};

const baseSelect = `
  SELECT
    e.id,
    e.paciente_id,
    e.registro_solicitud_id,
    e.semana_epidemiologica,
    e.anio_epidemiologico,
    DATE_FORMAT(e.fecha_atencion, '%Y-%m-%d') AS fecha_atencion,
    DATE_FORMAT(e.fecha_notificacion, '%Y-%m-%d') AS fecha_notificacion,
    COALESCE(NULLIF(e.establecimiento_salud, ''), cs.descripcion) AS establecimiento_salud,
    e.centro_salud_id,
    cs.descripcion AS centro_salud_nombre,
    e.grupo_etario,
    e.diagnostico_codigo,
    e.diagnostico_descripcion,
    e.tipo_caso,
    e.condicion_egreso,
    e.observaciones,
    e.usuario_registro_id,
    e.estatus,
    e.fecha_creacion,
    e.fecha_actualizacion,
    p.numero_historia_clinica,
    p.tipo_documento,
    p.prefijo_documento,
    p.numero_documento,
    p.es_cedula_madre,
    p.cedula_madre_prefijo,
    p.cedula_madre_numero,
    p.numero_hijo,
    p.primer_nombre,
    p.segundo_nombre,
    p.primer_apellido,
    p.segundo_apellido,
    CONCAT_WS(' ', p.primer_nombre, p.segundo_nombre, p.primer_apellido, p.segundo_apellido) AS paciente_nombre_completo,
    DATE_FORMAT(p.fecha_nacimiento, '%Y-%m-%d') AS fecha_nacimiento,
    p.edad_informada,
    p.unidad_edad_informada,
    COALESCE(NULLIF(p.sexo, ''), s.nombre) AS sexo
  FROM epi_12_registro e
  INNER JOIN paciente p ON e.paciente_id = p.id
  LEFT JOIN lista_tipo_general s ON p.sexo_id = s.id AND s.tipo = 'sexo'
  LEFT JOIN lista_centro_salud cs ON e.centro_salud_id = cs.id
`;

const getRegistros = async (req, res) => {
  try {
    const {
      q,
      semana,
      anio,
      fecha,
      fecha_desde,
      fecha_hasta,
      tipo_caso,
      paciente_id,
      estatus = 1,
      limit = 200,
      offset = 0
    } = req.query;

    const whereClauses = ['e.estatus = ?'];
    const whereParams = [Number(estatus)];

    if (paciente_id) {
      whereClauses.push('e.paciente_id = ?');
      whereParams.push(Number(paciente_id));
    }

    if (semana !== undefined && semana !== null && String(semana).trim() !== '') {
      whereClauses.push('e.semana_epidemiologica = ?');
      whereParams.push(Number(semana));
    }

    if (anio !== undefined && anio !== null && String(anio).trim() !== '') {
      whereClauses.push('e.anio_epidemiologico = ?');
      whereParams.push(Number(anio));
    }

    if (tipo_caso) {
      whereClauses.push('UPPER(e.tipo_caso) = ?');
      whereParams.push(String(tipo_caso).trim().toUpperCase());
    }

    if (fecha) {
      const f = toDateOnly(fecha);
      if (f) {
        whereClauses.push('DATE(e.fecha_atencion) = ?');
        whereParams.push(f);
      }
    } else {
      if (fecha_desde) {
        const fd = toDateOnly(fecha_desde);
        if (fd) {
          whereClauses.push('DATE(e.fecha_atencion) >= ?');
          whereParams.push(fd);
        }
      }
      if (fecha_hasta) {
        const fh = toDateOnly(fecha_hasta);
        if (fh) {
          whereClauses.push('DATE(e.fecha_atencion) <= ?');
          whereParams.push(fh);
        }
      }
    }

    if (q) {
      const term = `%${String(q).trim()}%`;
      whereClauses.push(`(
        p.numero_historia_clinica LIKE ? OR
        p.numero_documento LIKE ? OR
        p.cedula_madre_numero LIKE ? OR
        p.primer_nombre LIKE ? OR
        p.primer_apellido LIKE ? OR
        CONCAT_WS(' ', p.primer_nombre, p.primer_apellido) LIKE ? OR
        e.diagnostico_codigo LIKE ? OR
        e.diagnostico_descripcion LIKE ? OR
        e.establecimiento_salud LIKE ?
      )`);
      whereParams.push(term, term, term, term, term, term, term, term, term);
    }

    const whereSql = whereClauses.join(' AND ');

    const [rows] = await db.query(
      `${baseSelect} WHERE ${whereSql} ORDER BY e.anio_epidemiologico DESC, e.semana_epidemiologica DESC, e.id DESC LIMIT ? OFFSET ?`,
      [...whereParams, Number(limit), Number(offset)]
    );

    const [totalRows] = await db.query(
      `SELECT COUNT(*) AS total
       FROM epi_12_registro e
       INNER JOIN paciente p ON e.paciente_id = p.id
       WHERE ${whereSql}`,
      whereParams
    );

    return res.json({
      status: 'success',
      total: totalRows[0]?.total || 0,
      limit: Number(limit),
      offset: Number(offset),
      data: rows
    });
  } catch (error) {
    console.error('Error al consultar registros EPI 12:', error);
    return res.status(500).json({ status: 'error', message: 'Error interno al consultar EPI 12', error: error.message });
  }
};

const getRegistroPorId = async (req, res) => {
  try {
    const { id } = req.params;
    const [rows] = await db.query(`${baseSelect} WHERE e.id = ? AND e.estatus = 1`, [Number(id)]);
    if (rows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'Registro EPI 12 no encontrado' });
    }
    return res.json({ status: 'success', data: rows[0] });
  } catch (error) {
    console.error('Error al obtener registro EPI 12:', error);
    return res.status(500).json({ status: 'error', message: 'Error interno al obtener EPI 12', error: error.message });
  }
};

const crearRegistro = async (req, res) => {
  try {
    const {
      paciente_id,
      registro_solicitud_id = null,
      semana_epidemiologica,
      anio_epidemiologico,
      fecha_atencion,
      fecha_notificacion = null,
      establecimiento_salud = null,
      centro_salud_id = null,
      grupo_etario = null,
      diagnostico_codigo = null,
      diagnostico_descripcion,
      tipo_caso = 'SOSPECHOSO',
      condicion_egreso = null,
      observaciones = null
    } = req.body;

    if (!paciente_id || !diagnostico_descripcion || !String(diagnostico_descripcion).trim()) {
      return res.status(400).json({
        status: 'error',
        message: 'Paciente y descripción diagnóstica son obligatorios.'
      });
    }

    const [pacRows] = await db.query(
      'SELECT id, fecha_nacimiento, edad_informada, unidad_edad_informada FROM paciente WHERE id = ? AND estatus = 1',
      [Number(paciente_id)]
    );
    if (pacRows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'El paciente seleccionado no existe.' });
    }
    const pac = pacRows[0];

    const fechaAtencionVal = toDateOnly(fecha_atencion) || toDateOnly(new Date());
    const fechaNotifVal = toDateOnly(fecha_notificacion) || fechaAtencionVal;
    const epiCalc = calcularSemanaEpidemiologica(fechaAtencionVal);

    const semanaVal = Number(semana_epidemiologica) > 0 ? Number(semana_epidemiologica) : epiCalc.semana;
    const anioVal = Number(anio_epidemiologico) > 1900 ? Number(anio_epidemiologico) : epiCalc.anio;
    const grupoEtarioVal = toUpperOrNull(grupo_etario) || calcularGrupoEtario(pac.fecha_nacimiento, pac.edad_informada, pac.unidad_edad_informada);

    let centroIdVal = centro_salud_id ? Number(centro_salud_id) : null;
    let estSaludVal = toUpperOrNull(establecimiento_salud);

    if (centroIdVal && !estSaludVal) {
      const [csRows] = await db.query('SELECT descripcion FROM lista_centro_salud WHERE id = ?', [centroIdVal]);
      if (csRows.length > 0) estSaludVal = toUpperOrNull(csRows[0].descripcion);
    }

    let solIdVal = registro_solicitud_id ? Number(registro_solicitud_id) : null;
    if (!solIdVal) {
      const [solRows] = await db.query(
        'SELECT id FROM registro_solicitud WHERE paciente_id = ? ORDER BY id DESC LIMIT 1',
        [Number(paciente_id)]
      );
      if (solRows.length > 0) solIdVal = solRows[0].id;
    }

    const auditUsuId = Number(req.usuario?.id) || Number(req.audit?.audit_usu_id) || 1;
    const auditIp = req.audit?.audit_ip || '127.0.0.1';
    const auditDepId = Number(req.audit?.audit_dep_id) || 1;

    const [ins] = await db.query(
      `INSERT INTO epi_12_registro (
        paciente_id, registro_solicitud_id, semana_epidemiologica, anio_epidemiologico,
        fecha_atencion, fecha_notificacion, establecimiento_salud, centro_salud_id,
        grupo_etario, diagnostico_codigo, diagnostico_descripcion, tipo_caso,
        condicion_egreso, observaciones, usuario_registro_id, estatus,
        audit_usu_id, audit_ip, audit_dep_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      [
        Number(paciente_id),
        solIdVal,
        semanaVal,
        anioVal,
        fechaAtencionVal,
        fechaNotifVal,
        estSaludVal,
        centroIdVal,
        grupoEtarioVal,
        toUpperOrNull(diagnostico_codigo),
        toUpperOrNull(diagnostico_descripcion),
        toUpperOrNull(tipo_caso) || 'SOSPECHOSO',
        toUpperOrNull(condicion_egreso),
        toUpperOrNull(observaciones),
        auditUsuId,
        auditUsuId,
        auditIp,
        auditDepId
      ]
    );

    const [created] = await db.query(`${baseSelect} WHERE e.id = ?`, [ins.insertId]);

    return res.status(201).json({
      status: 'success',
      message: 'Registro EPI 12 guardado correctamente.',
      data: created[0]
    });
  } catch (error) {
    console.error('Error al crear registro EPI 12:', error);
    return res.status(500).json({ status: 'error', message: 'Error interno al crear registro EPI 12', error: error.message });
  }
};

const actualizarRegistro = async (req, res) => {
  try {
    const { id } = req.params;
    const [existingRows] = await db.query('SELECT * FROM epi_12_registro WHERE id = ? AND estatus = 1', [Number(id)]);
    if (existingRows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'Registro EPI 12 no encontrado' });
    }
    const existing = existingRows[0];

    const {
      paciente_id = existing.paciente_id,
      registro_solicitud_id = existing.registro_solicitud_id,
      semana_epidemiologica,
      anio_epidemiologico,
      fecha_atencion,
      fecha_notificacion,
      establecimiento_salud,
      centro_salud_id,
      grupo_etario,
      diagnostico_codigo,
      diagnostico_descripcion,
      tipo_caso,
      condicion_egreso,
      observaciones
    } = req.body;

    const fechaAtencionVal = toDateOnly(fecha_atencion) || toDateOnly(existing.fecha_atencion);
    const fechaNotifVal = toDateOnly(fecha_notificacion) || toDateOnly(existing.fecha_notificacion) || fechaAtencionVal;
    const epiCalc = calcularSemanaEpidemiologica(fechaAtencionVal);

    const semanaVal = Number(semana_epidemiologica) > 0
      ? Number(semana_epidemiologica)
      : (existing.semana_epidemiologica || epiCalc.semana);
    const anioVal = Number(anio_epidemiologico) > 1900
      ? Number(anio_epidemiologico)
      : (existing.anio_epidemiologico || epiCalc.anio);

    const diagDescVal = diagnostico_descripcion !== undefined
      ? toUpperOrNull(diagnostico_descripcion)
      : existing.diagnostico_descripcion;

    if (!diagDescVal) {
      return res.status(400).json({ status: 'error', message: 'La descripción diagnóstica es obligatoria.' });
    }

    const auditUsuId = Number(req.usuario?.id) || Number(req.audit?.audit_usu_id) || 1;
    const auditIp = req.audit?.audit_ip || '127.0.0.1';
    const auditDepId = Number(req.audit?.audit_dep_id) || 1;

    await db.query(
      `UPDATE epi_12_registro
       SET paciente_id = ?,
           registro_solicitud_id = ?,
           semana_epidemiologica = ?,
           anio_epidemiologico = ?,
           fecha_atencion = ?,
           fecha_notificacion = ?,
           establecimiento_salud = ?,
           centro_salud_id = ?,
           grupo_etario = ?,
           diagnostico_codigo = ?,
           diagnostico_descripcion = ?,
           tipo_caso = ?,
           condicion_egreso = ?,
           observaciones = ?,
           audit_usu_id = ?,
           audit_ip = ?,
           audit_dep_id = ?
       WHERE id = ?`,
      [
        Number(paciente_id),
        registro_solicitud_id ? Number(registro_solicitud_id) : null,
        semanaVal,
        anioVal,
        fechaAtencionVal,
        fechaNotifVal,
        establecimiento_salud !== undefined ? toUpperOrNull(establecimiento_salud) : existing.establecimiento_salud,
        centro_salud_id !== undefined ? (centro_salud_id ? Number(centro_salud_id) : null) : existing.centro_salud_id,
        grupo_etario !== undefined ? (toUpperOrNull(grupo_etario) || existing.grupo_etario) : existing.grupo_etario,
        diagnostico_codigo !== undefined ? toUpperOrNull(diagnostico_codigo) : existing.diagnostico_codigo,
        diagDescVal,
        tipo_caso !== undefined ? (toUpperOrNull(tipo_caso) || existing.tipo_caso) : existing.tipo_caso,
        condicion_egreso !== undefined ? toUpperOrNull(condicion_egreso) : existing.condicion_egreso,
        observaciones !== undefined ? toUpperOrNull(observaciones) : existing.observaciones,
        auditUsuId,
        auditIp,
        auditDepId,
        Number(id)
      ]
    );

    const [updated] = await db.query(`${baseSelect} WHERE e.id = ?`, [Number(id)]);
    return res.json({
      status: 'success',
      message: 'Registro EPI 12 actualizado correctamente.',
      data: updated[0]
    });
  } catch (error) {
    console.error('Error al actualizar registro EPI 12:', error);
    return res.status(500).json({ status: 'error', message: 'Error interno al actualizar EPI 12', error: error.message });
  }
};

const eliminarRegistro = async (req, res) => {
  try {
    const { id } = req.params;
    const auditUsuId = Number(req.usuario?.id) || Number(req.audit?.audit_usu_id) || 1;
    const auditIp = req.audit?.audit_ip || '127.0.0.1';
    const auditDepId = Number(req.audit?.audit_dep_id) || 1;

    const [result] = await db.query(
      'UPDATE epi_12_registro SET estatus = 0, audit_usu_id = ?, audit_ip = ?, audit_dep_id = ? WHERE id = ? AND estatus = 1',
      [auditUsuId, auditIp, auditDepId, Number(id)]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ status: 'error', message: 'Registro EPI 12 no encontrado' });
    }

    return res.json({ status: 'success', message: 'Registro EPI 12 eliminado correctamente.' });
  } catch (error) {
    console.error('Error al eliminar registro EPI 12:', error);
    return res.status(500).json({ status: 'error', message: 'Error interno al eliminar EPI 12', error: error.message });
  }
};

const getCatalogos = async (req, res) => {
  try {
    const [centros] = await db.query(
      'SELECT id, descripcion FROM lista_centro_salud WHERE estatus = 1 ORDER BY descripcion ASC'
    );
    return res.json({
      status: 'success',
      data: {
        centros_salud: centros
      }
    });
  } catch (error) {
    console.error('Error al consultar catálogos EPI 12:', error);
    return res.status(500).json({ status: 'error', message: 'Error interno al consultar catálogos EPI 12' });
  }
};

module.exports = {
  getCatalogos,
  getRegistros,
  getRegistroPorId,
  crearRegistro,
  actualizarRegistro,
  eliminarRegistro
};

// backend/controllers/enfermedadActualController.js
const db = require('../config/db');

const resolverSolicitudYPaciente = async (id, connectionOrDb) => {
  if (!id) return { solicitudId: null, pacienteId: null };

  const [sol] = await connectionOrDb.query(
    'SELECT id, paciente_id FROM registro_solicitud WHERE id = ? LIMIT 1',
    [id]
  );
  if (sol.length > 0) {
    return { solicitudId: sol[0].id, pacienteId: sol[0].paciente_id };
  }

  const [solPorPac] = await connectionOrDb.query(
    'SELECT id, paciente_id FROM registro_solicitud WHERE paciente_id = ? ORDER BY id DESC LIMIT 1',
    [id]
  );
  if (solPorPac.length > 0) {
    return { solicitudId: solPorPac[0].id, pacienteId: solPorPac[0].paciente_id };
  }

  return { solicitudId: null, pacienteId: null };
};

const cleanText = (val, maxLen = null) => {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (!s) return null;
  return maxLen ? s.slice(0, maxLen) : s;
};

const cleanJsonArray = (val) => {
  if (!val) return null;
  let arr = val;
  if (typeof val === 'string') {
    try {
      arr = JSON.parse(val);
    } catch {
      arr = val.split(',').map((x) => x.trim()).filter(Boolean);
    }
  }
  if (!Array.isArray(arr)) return null;
  const filtered = arr.map((x) => String(x || '').trim()).filter(Boolean);
  return filtered.length > 0 ? JSON.stringify(filtered) : null;
};

const parseJsonArray = (val) => {
  if (!val) return [];
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const p = JSON.parse(val);
      return Array.isArray(p) ? p : [];
    } catch {
      return [];
    }
  }
  return [];
};

const getEnfermedadActual = async (req, res) => {
  try {
    const { id } = req.params;
    const { solicitudId, pacienteId } = await resolverSolicitudYPaciente(id, db);
    if (!solicitudId) {
      return res.status(404).json({ status: 'error', message: 'Solicitud clínica no encontrada' });
    }

    const [rows] = await db.query(
      `SELECT *
       FROM historia_enfermedad_actual
       WHERE registro_solicitud_id = ? AND estatus = 1
       ORDER BY id DESC LIMIT 1`,
      [solicitudId]
    );

    let data = null;
    if (rows.length > 0) {
      data = {
        ...rows[0],
        sintomas_asociados: parseJsonArray(rows[0].sintomas_asociados_json)
      };
    }

    return res.json({
      status: 'success',
      registro_solicitud_id: solicitudId,
      paciente_id: pacienteId,
      data
    });
  } catch (error) {
    console.error('Error al obtener enfermedad actual:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Error interno al consultar enfermedad actual',
      error: error.message
    });
  }
};

const saveEnfermedadActual = async (req, res) => {
  try {
    const { id } = req.params;
    const resolved = await resolverSolicitudYPaciente(id || req.body.registro_solicitud_id || req.body.paciente_id, db);
    const targetSolicitudId = Number(req.body.registro_solicitud_id || resolved.solicitudId) || null;
    const targetPacienteId = Number(req.body.paciente_id || resolved.pacienteId) || null;

    if (!targetSolicitudId) {
      return res.status(404).json({ status: 'error', message: 'Solicitud clínica no encontrada' });
    }

    const audit = req.audit || {
      audit_usu_id: req.usuario?.id ? String(req.usuario.id) : '1',
      audit_ip: '127.0.0.1',
      audit_dep_id: '1'
    };

    const motivo_consulta = cleanText(req.body.motivo_consulta);
    const enfermedad_actual = cleanText(req.body.enfermedad_actual);
    const tiempo_evolucion = cleanText(req.body.tiempo_evolucion, 100);
    const sintomas_asociados_json = cleanJsonArray(req.body.sintomas_asociados ?? req.body.sintomas_asociados_json);
    const observaciones = cleanText(req.body.observaciones);

    if (!motivo_consulta && !enfermedad_actual) {
      return res.status(400).json({
        status: 'error',
        message: 'Debe indicar al menos el motivo de consulta o la descripción de la enfermedad actual.'
      });
    }

    const [existente] = await db.query(
      'SELECT id FROM historia_enfermedad_actual WHERE registro_solicitud_id = ? AND estatus = 1 ORDER BY id DESC LIMIT 1',
      [targetSolicitudId]
    );

    let finalId;
    if (existente.length > 0) {
      finalId = existente[0].id;
      await db.query(
        `UPDATE historia_enfermedad_actual
         SET paciente_id = COALESCE(?, paciente_id),
             motivo_consulta = ?,
             enfermedad_actual = ?,
             tiempo_evolucion = ?,
             sintomas_asociados_json = ?,
             observaciones = ?,
             audit_usu_id = ?,
             audit_ip = ?,
             audit_dep_id = ?
         WHERE id = ?`,
        [
          targetPacienteId,
          motivo_consulta,
          enfermedad_actual,
          tiempo_evolucion,
          sintomas_asociados_json,
          observaciones,
          String(audit.audit_usu_id || '1'),
          String(audit.audit_ip || '127.0.0.1'),
          String(audit.audit_dep_id || '1'),
          finalId
        ]
      );
    } else {
      const [ins] = await db.query(
        `INSERT INTO historia_enfermedad_actual (
          paciente_id, registro_solicitud_id, motivo_consulta, enfermedad_actual,
          tiempo_evolucion, sintomas_asociados_json, observaciones, estatus,
          audit_usu_id, audit_ip, audit_dep_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        [
          targetPacienteId,
          targetSolicitudId,
          motivo_consulta,
          enfermedad_actual,
          tiempo_evolucion,
          sintomas_asociados_json,
          observaciones,
          String(audit.audit_usu_id || '1'),
          String(audit.audit_ip || '127.0.0.1'),
          String(audit.audit_dep_id || '1')
        ]
      );
      finalId = ins.insertId;
    }

    const [savedRows] = await db.query('SELECT * FROM historia_enfermedad_actual WHERE id = ?', [finalId]);
    const saved = savedRows[0]
      ? { ...savedRows[0], sintomas_asociados: parseJsonArray(savedRows[0].sintomas_asociados_json) }
      : null;

    return res.json({
      status: 'success',
      message: 'Enfermedad actual guardada exitosamente',
      registro_solicitud_id: targetSolicitudId,
      paciente_id: targetPacienteId,
      data: saved
    });
  } catch (error) {
    console.error('Error al guardar enfermedad actual:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Error interno al guardar enfermedad actual',
      error: error.message
    });
  }
};

const deleteEnfermedadActual = async (req, res) => {
  try {
    const { id } = req.params;
    const { solicitudId } = await resolverSolicitudYPaciente(id, db);
    const audit = req.audit || { audit_usu_id: '1', audit_ip: '127.0.0.1', audit_dep_id: '1' };

    const [result] = await db.query(
      `UPDATE historia_enfermedad_actual
       SET estatus = 0, audit_usu_id = ?, audit_ip = ?, audit_dep_id = ?
       WHERE (id = ? OR registro_solicitud_id = ?) AND estatus = 1`,
      [String(audit.audit_usu_id || '1'), String(audit.audit_ip || '127.0.0.1'), String(audit.audit_dep_id || '1'), id, solicitudId || 0]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ status: 'error', message: 'Registro de enfermedad actual no encontrado' });
    }

    return res.json({ status: 'success', message: 'Registro de enfermedad actual eliminado correctamente' });
  } catch (error) {
    console.error('Error al eliminar enfermedad actual:', error);
    return res.status(500).json({ status: 'error', message: 'Error interno al eliminar enfermedad actual', error: error.message });
  }
};

module.exports = {
  getEnfermedadActual,
  saveEnfermedadActual,
  deleteEnfermedadActual
};

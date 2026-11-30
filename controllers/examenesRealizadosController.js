// backend/controllers/examenesRealizadosController.js
const fs = require('fs');
const path = require('path');
const db = require('../config/db');

const UPLOADS_ROOT = path.join(__dirname, '../uploads');
const EVALUACIONES_DIR = path.join(UPLOADS_ROOT, 'evaluaciones_realizados');

const ensureUploadDirs = () => {
  if (!fs.existsSync(UPLOADS_ROOT)) {
    fs.mkdirSync(UPLOADS_ROOT, { recursive: true });
  }
  if (!fs.existsSync(EVALUACIONES_DIR)) {
    fs.mkdirSync(EVALUACIONES_DIR, { recursive: true });
  }
};

ensureUploadDirs();

const safeUnlink = (rutaArchivo, nombreArchivo) => {
  try {
    const candidates = [];
    if (nombreArchivo) {
      candidates.push(path.join(EVALUACIONES_DIR, path.basename(String(nombreArchivo))));
    }
    if (rutaArchivo) {
      const cleanRel = String(rutaArchivo).replace(/^\/+/, '');
      candidates.push(path.join(__dirname, '../', cleanRel));
    }
    for (const filePath of candidates) {
      const resolved = path.resolve(filePath);
      if (resolved.startsWith(path.resolve(UPLOADS_ROOT)) && fs.existsSync(resolved)) {
        fs.unlinkSync(resolved);
        break;
      }
    }
  } catch (err) {
    console.warn('No se pudo eliminar archivo físico:', err.message);
  }
};

/**
 * POST /api/examenes-realizados/upload
 */
const subirArchivoEvaluacion = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        status: 'error',
        message: 'Debe adjuntar un archivo PDF o imagen válida.'
      });
    }

    const pacienteId = Number(req.body?.paciente_id);
    if (!pacienteId || Number.isNaN(pacienteId) || pacienteId <= 0) {
      safeUnlink(null, req.file.filename);
      return res.status(400).json({
        status: 'error',
        message: 'El identificador del paciente (paciente_id) es obligatorio.'
      });
    }

    const [pacRows] = await db.query('SELECT id FROM paciente WHERE id = ? AND estatus = 1 LIMIT 1', [pacienteId]);
    if (pacRows.length === 0) {
      safeUnlink(null, req.file.filename);
      return res.status(404).json({
        status: 'error',
        message: 'El paciente indicado no existe o está inactivo.'
      });
    }

    const rawSolId = req.body?.registro_solicitud_id;
    const registroSolicitudId =
      rawSolId !== undefined && rawSolId !== null && String(rawSolId).trim() !== '' && String(rawSolId).toLowerCase() !== 'null' && String(rawSolId).toLowerCase() !== 'undefined'
        ? Number(rawSolId)
        : null;

    const rawEvalId = req.body?.referencia_evaluacion_id;
    const referenciaEvaluacionId =
      rawEvalId !== undefined && rawEvalId !== null && String(rawEvalId).trim() !== '' && String(rawEvalId).toLowerCase() !== 'null' && String(rawEvalId).toLowerCase() !== 'undefined'
        ? Number(rawEvalId)
        : null;

    const tipoEvaluacion = req.body?.tipo_evaluacion
      ? String(req.body.tipo_evaluacion).trim().slice(0, 150)
      : null;

    const nombreOriginal = String(req.file.originalname || req.file.filename).slice(0, 255);
    const nombreArchivo = String(req.file.filename).slice(0, 255);
    const rutaArchivo = `/uploads/evaluaciones_realizados/${nombreArchivo}`;
    const tipoMime = String(req.file.mimetype || 'application/octet-stream').slice(0, 100);
    const tamanoBytes = Number(req.file.size) || 0;

    const audit = req.audit || {
      audit_usu_id: req.usuario?.id ? String(req.usuario.id) : '1',
      audit_ip: '127.0.0.1',
      audit_dep_id: '1'
    };

    const [ins] = await db.query(
      `INSERT INTO examenes_realizados (
        paciente_id,
        registro_solicitud_id,
        referencia_evaluacion_id,
        tipo_evaluacion,
        nombre_original,
        nombre_archivo,
        ruta_archivo,
        tipo_mime,
        tamano_bytes,
        estatus,
        audit_usu_id,
        audit_ip,
        audit_dep_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      [
        pacienteId,
        registroSolicitudId && !Number.isNaN(registroSolicitudId) ? registroSolicitudId : null,
        referenciaEvaluacionId && !Number.isNaN(referenciaEvaluacionId) ? referenciaEvaluacionId : null,
        tipoEvaluacion,
        nombreOriginal,
        nombreArchivo,
        rutaArchivo,
        tipoMime,
        tamanoBytes,
        audit.audit_usu_id,
        audit.audit_ip,
        audit.audit_dep_id
      ]
    );

    const [created] = await db.query(
      'SELECT * FROM examenes_realizados WHERE id = ? LIMIT 1',
      [ins.insertId]
    );

    const row = created[0];
    return res.status(201).json({
      status: 'success',
      message: 'Archivo de evaluación cargado exitosamente.',
      data: {
        ...row,
        url: row.ruta_archivo
      }
    });
  } catch (error) {
    if (req.file?.filename) {
      safeUnlink(null, req.file.filename);
    }
    console.error('Error en subirArchivoEvaluacion:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Error interno al guardar el archivo de evaluación.',
      error: error.message
    });
  }
};

/**
 * GET /api/examenes-realizados/paciente/:paciente_id
 */
const listarPorPaciente = async (req, res) => {
  try {
    const pacienteId = Number(req.params.paciente_id);
    if (!pacienteId || Number.isNaN(pacienteId) || pacienteId <= 0) {
      return res.status(400).json({
        status: 'error',
        message: 'El parámetro paciente_id no es válido.'
      });
    }

    const { registro_solicitud_id, solo_pendientes, tipo_evaluacion } = req.query;
    const where = ['paciente_id = ?', 'estatus = 1'];
    const params = [pacienteId];

    if (String(solo_pendientes) === '1' || String(solo_pendientes).toLowerCase() === 'true') {
      where.push('registro_solicitud_id IS NULL');
    } else if (
      registro_solicitud_id !== undefined &&
      registro_solicitud_id !== null &&
      String(registro_solicitud_id).trim() !== '' &&
      String(registro_solicitud_id).toLowerCase() !== 'null'
    ) {
      where.push('(registro_solicitud_id = ? OR registro_solicitud_id IS NULL)');
      params.push(Number(registro_solicitud_id));
    }

    if (tipo_evaluacion && String(tipo_evaluacion).trim() !== '') {
      where.push('UPPER(TRIM(tipo_evaluacion)) = UPPER(TRIM(?))');
      params.push(String(tipo_evaluacion).trim());
    }

    const [rows] = await db.query(
      `SELECT * FROM examenes_realizados WHERE ${where.join(' AND ')} ORDER BY id DESC`,
      params
    );

    const data = rows.map((r) => ({
      ...r,
      url: r.ruta_archivo
    }));

    return res.json({
      status: 'success',
      data
    });
  } catch (error) {
    console.error('Error en listarPorPaciente examenes_realizados:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Error al listar los archivos de evaluaciones.',
      error: error.message
    });
  }
};

/**
 * DELETE /api/examenes-realizados/:id
 */
const eliminarArchivoEvaluacion = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!id || Number.isNaN(id) || id <= 0) {
      return res.status(400).json({ status: 'error', message: 'ID inválido.' });
    }

    const [rows] = await db.query(
      'SELECT * FROM examenes_realizados WHERE id = ? AND estatus = 1 LIMIT 1',
      [id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'Archivo de evaluación no encontrado.' });
    }

    const archivo = rows[0];
    safeUnlink(archivo.ruta_archivo, archivo.nombre_archivo);

    const audit = req.audit || {
      audit_usu_id: req.usuario?.id ? String(req.usuario.id) : '1',
      audit_ip: '127.0.0.1',
      audit_dep_id: '1'
    };

    await db.query(
      `UPDATE examenes_realizados
       SET estatus = 0, audit_usu_id = ?, audit_ip = ?, audit_dep_id = ?
       WHERE id = ?`,
      [audit.audit_usu_id, audit.audit_ip, audit.audit_dep_id, id]
    );

    return res.json({
      status: 'success',
      message: 'Archivo eliminado correctamente.'
    });
  } catch (error) {
    console.error('Error en eliminarArchivoEvaluacion:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Error interno al eliminar el archivo de evaluación.',
      error: error.message
    });
  }
};

/**
 * Helper transaccional: asocia archivos pendientes (registro_solicitud_id IS NULL)
 * y vincula referencia_evaluacion_id al guardar/actualizar registro_solicitud.
 */
const asociarExamenesPendientesASolicitud = async (connection, pacienteId, registroSolicitudId, audit = {}) => {
  if (!pacienteId || !registroSolicitudId) return;

  await connection.query(
    `UPDATE examenes_realizados
     SET registro_solicitud_id = ?,
         audit_usu_id = COALESCE(?, audit_usu_id),
         audit_ip = COALESCE(?, audit_ip),
         audit_dep_id = COALESCE(?, audit_dep_id)
     WHERE paciente_id = ?
       AND registro_solicitud_id IS NULL
       AND estatus = 1`,
    [
      Number(registroSolicitudId),
      audit.audit_usu_id || null,
      audit.audit_ip || null,
      audit.audit_dep_id || null,
      Number(pacienteId)
    ]
  );

  // Sincronizar referencia_evaluacion_id si existen evaluaciones creadas para esta solicitud
  await connection.query(
    `UPDATE examenes_realizados er
     JOIN referencia_evaluacion re
       ON re.registro_solicitud_id = er.registro_solicitud_id
      AND UPPER(TRIM(re.tipo)) = UPPER(TRIM(er.tipo_evaluacion))
      AND re.estatus = 1
     SET er.referencia_evaluacion_id = re.id
     WHERE er.registro_solicitud_id = ?
       AND er.estatus = 1`,
    [Number(registroSolicitudId)]
  );
};

module.exports = {
  UPLOADS_ROOT,
  EVALUACIONES_DIR,
  ensureUploadDirs,
  subirArchivoEvaluacion,
  listarPorPaciente,
  eliminarArchivoEvaluacion,
  asociarExamenesPendientesASolicitud
};

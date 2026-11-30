const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const pool = require('../config/db');

async function migrate() {
  const conn = await pool.getConnection();
  try {
    console.log('Iniciando migración: tabla examenes_realizados...');

    await conn.query(`
      CREATE TABLE IF NOT EXISTS examenes_realizados (
        id INT(11) NOT NULL AUTO_INCREMENT PRIMARY KEY,
        paciente_id INT(11) NOT NULL,
        registro_solicitud_id INT(11) NULL DEFAULT NULL,
        referencia_evaluacion_id INT(11) NULL DEFAULT NULL,
        tipo_evaluacion VARCHAR(150) NULL DEFAULT NULL,
        nombre_original VARCHAR(255) NULL DEFAULT NULL,
        nombre_archivo VARCHAR(255) NULL DEFAULT NULL,
        ruta_archivo VARCHAR(500) NULL DEFAULT NULL,
        tipo_mime VARCHAR(100) NULL DEFAULT NULL,
        tamano_bytes INT(11) NULL DEFAULT NULL,
        estatus TINYINT(1) NOT NULL DEFAULT 1,
        fecha_creacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        fecha_actualizacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        audit_usu_id VARCHAR(255) NULL DEFAULT NULL,
        audit_ip VARCHAR(45) NULL DEFAULT NULL,
        audit_dep_id VARCHAR(50) NULL DEFAULT NULL,
        KEY idx_ex_paciente (paciente_id),
        KEY idx_ex_solicitud (registro_solicitud_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    console.log('Tabla examenes_realizados verificada/creada correctamente.');
  } finally {
    conn.release();
    await pool.end();
  }
}

migrate()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Error en migración examenes_realizados:', err);
    process.exit(1);
  });

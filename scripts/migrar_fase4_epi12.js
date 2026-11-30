const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const pool = require('../config/db');

async function migrate() {
  const conn = await pool.getConnection();
  try {
    console.log('Iniciando migración Fase 4: tabla epi_12_registro...');

    await conn.query(`
      CREATE TABLE IF NOT EXISTS epi_12_registro (
        id INT AUTO_INCREMENT PRIMARY KEY,
        paciente_id INT NOT NULL,
        registro_solicitud_id INT NULL,
        semana_epidemiologica INT NOT NULL,
        anio_epidemiologico INT NOT NULL,
        fecha_atencion DATE NOT NULL,
        fecha_notificacion DATE NULL,
        establecimiento_salud VARCHAR(255) NULL,
        centro_salud_id INT NULL,
        grupo_etario VARCHAR(80) NOT NULL,
        diagnostico_codigo VARCHAR(30) NULL,
        diagnostico_descripcion VARCHAR(255) NOT NULL,
        tipo_caso VARCHAR(40) NOT NULL DEFAULT 'SOSPECHOSO',
        condicion_egreso VARCHAR(80) NULL,
        observaciones TEXT NULL,
        usuario_registro_id INT NULL,
        estatus TINYINT NOT NULL DEFAULT 1,
        fecha_creacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        fecha_actualizacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        audit_usu_id INT NULL,
        audit_ip VARCHAR(45) NULL,
        audit_dep_id INT NULL,
        INDEX idx_epi12_paciente (paciente_id),
        INDEX idx_epi12_semana_anio (anio_epidemiologico, semana_epidemiologica),
        INDEX idx_epi12_fecha_atencion (fecha_atencion),
        INDEX idx_epi12_estatus (estatus)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    console.log('Tabla epi_12_registro verificada/creada correctamente.');
  } finally {
    conn.release();
    await pool.end();
  }
}

migrate()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Error en migración Fase 4 EPI 12:', err);
    process.exit(1);
  });

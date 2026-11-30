// backend/scripts/migrar_fase1_arquitectura.js
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const db = require('../config/db');

const addColumnIfNotExists = async (table, column, definition) => {
  const [rows] = await db.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (rows.length === 0) {
    await db.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
    console.log(`+ ${table}.${column} agregada`);
  } else {
    console.log(`= ${table}.${column} ya existe`);
  }
};

async function run() {
  console.log('=== Migración Fase 1 Arquitectura (MySQL/MariaDB sin FK ni uid) ===');

  // 1. Tabla paciente
  await addColumnIfNotExists('paciente', 'prefijo_documento', 'VARCHAR(5) NULL AFTER `tipo_documento`');
  await addColumnIfNotExists('paciente', 'contacto_nacionalidad', 'VARCHAR(100) NULL AFTER `contacto_apellidos`');
  await addColumnIfNotExists('paciente', 'contacto_prefijo_documento', 'VARCHAR(5) NULL AFTER `contacto_tipo_documento`');
  await addColumnIfNotExists('paciente', 'contacto_telefono_principal', 'VARCHAR(25) NULL');
  await addColumnIfNotExists('paciente', 'contacto_telefono_secundario', 'VARCHAR(25) NULL');
  await addColumnIfNotExists('paciente', 'contacto_telefono_adicional', 'VARCHAR(25) NULL');

  // 2. Tabla paciente_contacto_responsable
  await addColumnIfNotExists('paciente_contacto_responsable', 'nacionalidad', 'VARCHAR(100) NULL AFTER `apellidos`');
  await addColumnIfNotExists('paciente_contacto_responsable', 'prefijo_documento', 'VARCHAR(5) NULL AFTER `tipo_documento`');
  await addColumnIfNotExists('paciente_contacto_responsable', 'telefono_principal', 'VARCHAR(25) NULL');
  await addColumnIfNotExists('paciente_contacto_responsable', 'telefono_secundario', 'VARCHAR(20) NULL');
  await addColumnIfNotExists('paciente_contacto_responsable', 'telefono_adicional', 'VARCHAR(20) NULL');

  // 3. Tabla registro_solicitud
  await addColumnIfNotExists('registro_solicitud', 'medico_especialidad_otra', 'VARCHAR(150) NULL AFTER `medico_especialidad`');

  // 4. Tabla referencia_documento (sin FOREIGN KEY ni uid)
  await db.query(`
    CREATE TABLE IF NOT EXISTS referencia_documento (
      id INT(11) NOT NULL AUTO_INCREMENT,
      registro_solicitud_id INT(11) NOT NULL DEFAULT 0,
      paciente_id INT(11) NULL,
      nombre_original VARCHAR(255) NOT NULL,
      nombre_archivo VARCHAR(255) NOT NULL,
      ruta_archivo VARCHAR(500) NOT NULL,
      mime_type VARCHAR(100) NULL,
      tipo_mime VARCHAR(100) NULL,
      tamano_bytes INT(11) NULL,
      descripcion VARCHAR(255) NULL,
      estatus TINYINT(1) NOT NULL DEFAULT 1,
      fecha_creacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      fecha_actualizacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      audit_usu_id VARCHAR(255) NULL,
      audit_ip VARCHAR(45) NULL,
      audit_dep_id VARCHAR(50) NULL,
      PRIMARY KEY (id),
      KEY idx_refdoc_solicitud (registro_solicitud_id),
      KEY idx_refdoc_paciente (paciente_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await addColumnIfNotExists('referencia_documento', 'tipo_mime', 'VARCHAR(100) NULL AFTER `mime_type`');
  await db.query('UPDATE referencia_documento SET tipo_mime = mime_type WHERE tipo_mime IS NULL AND mime_type IS NOT NULL');

  // 5. Backfill prefijos desde tipo_documento / contacto_tipo_documento existentes
  await db.query(`
    UPDATE paciente
    SET prefijo_documento = CASE
      WHEN LOWER(TRIM(COALESCE(tipo_documento, ''))) LIKE '%cédula e%' OR LOWER(TRIM(COALESCE(tipo_documento, ''))) LIKE '%cedula e%' THEN 'E'
      WHEN LOWER(TRIM(COALESCE(tipo_documento, ''))) LIKE '%cédula%' OR LOWER(TRIM(COALESCE(tipo_documento, ''))) LIKE '%cedula%' THEN 'V'
      ELSE prefijo_documento
    END
    WHERE prefijo_documento IS NULL
  `);

  await db.query(`
    UPDATE paciente
    SET contacto_prefijo_documento = CASE
      WHEN LOWER(TRIM(COALESCE(contacto_tipo_documento, ''))) LIKE '% e' THEN 'E'
      WHEN contacto_numero_documento IS NOT NULL AND TRIM(contacto_numero_documento) != '' THEN 'V'
      ELSE contacto_prefijo_documento
    END
    WHERE contacto_prefijo_documento IS NULL
  `);

  await db.query(`
    UPDATE paciente_contacto_responsable
    SET prefijo_documento = CASE
      WHEN LOWER(TRIM(COALESCE(tipo_documento, ''))) LIKE '% e' THEN 'E'
      WHEN numero_documento IS NOT NULL AND TRIM(numero_documento) != '' THEN 'V'
      ELSE prefijo_documento
    END
    WHERE prefijo_documento IS NULL
  `);

  // 6. Asegurar catálogos en lista_tipo_general
  await db.query(`
    UPDATE lista_tipo_general
    SET estatus = 0
    WHERE tipo = 'tipo_documento_referencia'
      AND LOWER(nombre) IN ('cédula v', 'cedula v', 'cédula e', 'cedula e', 'acta de nacimiento', 'no indicado')
  `);
  await db.query(`
    UPDATE lista_tipo_general
    SET estatus = 1
    WHERE tipo = 'tipo_documento_referencia'
      AND LOWER(nombre) IN ('cédula', 'cedula', 'no cédulado', 'no cedulado', 'pasaporte', 'sin documento')
  `);
  await db.query(`
    UPDATE lista_tipo_general
    SET estatus = 0
    WHERE tipo = 'parentesco_referencia' AND LOWER(nombre) = 'otro familiar'
  `);
  await db.query(`
    UPDATE lista_tipo_general
    SET estatus = 0
    WHERE tipo = 'sexo_referencia' AND LOWER(nombre) IN ('indeterminado', 'desconocido')
  `);
  await db.query(`
    UPDATE lista_tipo_general
    SET estatus = 0
    WHERE tipo = 'estado_clinico_referido' AND LOWER(nombre) = 'sin documentar'
  `);

  console.log('=== Migración Fase 1 Arquitectura completada ===');
  process.exit(0);
}

run().catch((err) => {
  console.error('Error en migración Fase 1 Arquitectura:', err);
  process.exit(1);
});

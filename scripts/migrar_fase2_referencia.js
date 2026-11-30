// backend/scripts/migrar_fase2_referencia.js
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const db = require('../config/db');

async function addColumnIfMissing(table, column, definition) {
  const [cols] = await db.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (cols.length === 0) {
    await db.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
    console.log(`+ ${table}.${column}`);
  }
}

async function run() {
  console.log('=== Migración Fase 2: Centro de Referencia ===');

  // 1. Campos de Médico Remitente en users
  await addColumnIfMissing('users', 'cedula', 'VARCHAR(20) NULL DEFAULT NULL AFTER `nombres`');
  await addColumnIfMissing('users', 'especialidad', 'VARCHAR(100) NULL DEFAULT NULL AFTER `cedula`');
  await addColumnIfMissing('users', 'especialidad_otra', 'VARCHAR(150) NULL DEFAULT NULL AFTER `especialidad`');
  await addColumnIfMissing('users', 'registro_mms', 'VARCHAR(80) NULL DEFAULT NULL AFTER `especialidad_otra`');
  await addColumnIfMissing('users', 'registro_cm', 'VARCHAR(80) NULL DEFAULT NULL AFTER `registro_mms`');

  // 2. Nacionalidad representante en paciente y paciente_contacto_responsable
  await addColumnIfMissing('paciente', 'contacto_nacionalidad', 'VARCHAR(100) NULL DEFAULT NULL AFTER `contacto_apellidos`');
  await addColumnIfMissing('paciente_contacto_responsable', 'nacionalidad', 'VARCHAR(100) NULL DEFAULT NULL AFTER `apellidos`');
  await addColumnIfMissing('paciente_contacto_responsable', 'tipo_documento', 'VARCHAR(50) NULL DEFAULT NULL AFTER `tipo_documento_id`');

  // 3. Especialidad Otra y Correlativo por Centro en registro_solicitud
  await addColumnIfMissing('registro_solicitud', 'medico_especialidad_otra', 'VARCHAR(150) NULL DEFAULT NULL AFTER `medico_especialidad`');
  await addColumnIfMissing('registro_solicitud', 'correlativo_centro', 'INT(11) NULL DEFAULT NULL AFTER `centro_origen_nombre`');

  // Backfill de correlativo_centro para referencias existentes
  const [refRows] = await db.query(
    `SELECT id, centro_salud_id, correlativo_centro
     FROM registro_solicitud
     WHERE (fecha_referencia IS NOT NULL OR estado_referencia IS NOT NULL OR usuario_referencia_id IS NOT NULL)
     ORDER BY id ASC`
  );
  const counters = new Map();
  for (const r of refRows) {
    const key = r.centro_salud_id ? String(r.centro_salud_id) : '0';
    const nextNum = (counters.get(key) || 0) + 1;
    counters.set(key, nextNum);
    if (!r.correlativo_centro) {
      await db.query('UPDATE registro_solicitud SET correlativo_centro = ? WHERE id = ?', [nextNum, r.id]);
    } else if (r.correlativo_centro >= nextNum) {
      counters.set(key, Number(r.correlativo_centro));
    }
  }

  // 4. Tabla referencia_documento para adjuntos PDF/Imágenes
  await db.query(`
    CREATE TABLE IF NOT EXISTS \`referencia_documento\` (
      \`id\` INT(11) NOT NULL AUTO_INCREMENT,
      \`registro_solicitud_id\` INT(11) NOT NULL DEFAULT 0,
      \`paciente_id\` INT(11) NULL DEFAULT NULL,
      \`nombre_original\` VARCHAR(255) NOT NULL,
      \`nombre_archivo\` VARCHAR(255) NOT NULL,
      \`ruta_archivo\` VARCHAR(500) NOT NULL,
      \`mime_type\` VARCHAR(100) NULL DEFAULT NULL,
      \`tamano_bytes\` INT(11) NULL DEFAULT NULL,
      \`descripcion\` VARCHAR(255) NULL DEFAULT NULL,
      \`estatus\` TINYINT(1) NOT NULL DEFAULT 1,
      \`fecha_creacion\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP(),
      \`fecha_actualizacion\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP() ON UPDATE CURRENT_TIMESTAMP(),
      \`audit_usu_id\` VARCHAR(255) NULL DEFAULT NULL,
      \`audit_ip\` VARCHAR(45) NULL DEFAULT NULL,
      \`audit_dep_id\` VARCHAR(50) NULL DEFAULT NULL,
      PRIMARY KEY (\`id\`),
      KEY \`idx_ref_doc_solicitud\` (\`registro_solicitud_id\`),
      KEY \`idx_ref_doc_paciente\` (\`paciente_id\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log('+ Tabla referencia_documento verificada');

  // 5. Actualizar catálogos lista_tipo_general según Fase 2
  // tipo_documento_referencia: Cédula, No Cédulado, Pasaporte, Sin documento
  await db.query(
    `UPDATE lista_tipo_general SET estatus = 0 WHERE tipo = 'tipo_documento_referencia'`
  );
  const docsFase2 = [
    { nombre: 'Cédula', orden: 1 },
    { nombre: 'No Cédulado', orden: 2 },
    { nombre: 'Pasaporte', orden: 3 },
    { nombre: 'Sin documento', orden: 4 }
  ];
  for (const d of docsFase2) {
    const [ex] = await db.query(
      "SELECT id FROM lista_tipo_general WHERE tipo = 'tipo_documento_referencia' AND LOWER(nombre) = LOWER(?) LIMIT 1",
      [d.nombre]
    );
    if (ex.length > 0) {
      await db.query('UPDATE lista_tipo_general SET estatus = 1, orden = ? WHERE id = ?', [d.orden, ex[0].id]);
    } else {
      await db.query(
        "INSERT INTO lista_tipo_general (tipo, nombre, orden, estatus) VALUES ('tipo_documento_referencia', ?, ?, 1)",
        [d.nombre, d.orden]
      );
    }
  }

  // sexo_referencia: solo Femenino y Masculino
  await db.query(
    "UPDATE lista_tipo_general SET estatus = 0 WHERE tipo = 'sexo_referencia' AND nombre IN ('Indeterminado', 'Desconocido')"
  );

  // parentesco_referencia: quitar Otro familiar
  await db.query(
    "UPDATE lista_tipo_general SET estatus = 0 WHERE tipo = 'parentesco_referencia' AND LOWER(nombre) = 'otro familiar'"
  );

  // estado_clinico_referido: quitar Sin documentar (dejar Estable e Inestable)
  await db.query(
    "UPDATE lista_tipo_general SET estatus = 0 WHERE tipo = 'estado_clinico_referido' AND LOWER(nombre) = 'sin documentar'"
  );

  console.log('✓ Catálogos lista_tipo_general actualizados para Fase 2.');
  process.exit(0);
}

run().catch((err) => {
  console.error('Error en migración Fase 2:', err);
  process.exit(1);
});

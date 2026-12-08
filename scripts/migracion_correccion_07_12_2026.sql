-- ============================================================================
-- Migración: Correcciones Historia Clínica 07.12.2026
-- Base de Datos: pediatrico (MySQL / MariaDB)
-- Reglas: Sin FOREIGN KEY, sin UID, IDs autoincrementales, auditoría estándar,
--         cero pérdida de datos y ejecución idempotente.
-- ============================================================================

-- 1. Catálogo tipo_documento_referencia: desactivar 'Sin documento' (Slide 1)
UPDATE lista_tipo_general
SET estatus = 0
WHERE tipo = 'tipo_documento_referencia'
  AND LOWER(TRIM(nombre)) = 'sin documento';

-- 2. Catálogo sindrome_genetico: desactivar duplicados (Trisomía 13, 18, 21 sin epónimo) (Slide 22)
UPDATE lista_tipo_general
SET estatus = 0
WHERE tipo = 'sindrome_genetico'
  AND LOWER(TRIM(nombre)) IN ('trisomía 13', 'trisomia 13', 'trisomía 18', 'trisomia 18', 'trisomía 21', 'trisomia 21');

-- 3. Tabla historia_antecedente: agregar columnas de Endocarditis Infecciosa (Slide 21)
SET @sql := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'historia_antecedente' AND COLUMN_NAME = 'endocarditis_infecciosa'),
  'SELECT 1',
  "ALTER TABLE historia_antecedente ADD COLUMN endocarditis_infecciosa VARCHAR(20) NULL DEFAULT 'No' AFTER fiebre_reumatica_cardiopatia_previa"
));
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'historia_antecedente' AND COLUMN_NAME = 'endocarditis_fecha_inicio'),
  'SELECT 1',
  'ALTER TABLE historia_antecedente ADD COLUMN endocarditis_fecha_inicio DATE NULL AFTER endocarditis_infecciosa'
));
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'historia_antecedente' AND COLUMN_NAME = 'endocarditis_edad_valor'),
  'SELECT 1',
  'ALTER TABLE historia_antecedente ADD COLUMN endocarditis_edad_valor INT(11) NULL AFTER endocarditis_fecha_inicio'
));
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'historia_antecedente' AND COLUMN_NAME = 'endocarditis_edad_unidad'),
  'SELECT 1',
  'ALTER TABLE historia_antecedente ADD COLUMN endocarditis_edad_unidad VARCHAR(20) NULL AFTER endocarditis_edad_valor'
));
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'historia_antecedente' AND COLUMN_NAME = 'endocarditis_estructura_afectada'),
  'SELECT 1',
  'ALTER TABLE historia_antecedente ADD COLUMN endocarditis_estructura_afectada VARCHAR(250) NULL AFTER endocarditis_edad_unidad'
));
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'historia_antecedente' AND COLUMN_NAME = 'endocarditis_antibioticoterapia'),
  'SELECT 1',
  'ALTER TABLE historia_antecedente ADD COLUMN endocarditis_antibioticoterapia VARCHAR(500) NULL AFTER endocarditis_estructura_afectada'
));
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 4. Nueva tabla historia_enfermedad_actual (Slide 18 - sin FOREIGN KEY ni UID)
CREATE TABLE IF NOT EXISTS historia_enfermedad_actual (
  id INT(11) NOT NULL AUTO_INCREMENT,
  paciente_id INT(11) NULL,
  registro_solicitud_id INT(11) NOT NULL,
  motivo_consulta TEXT NULL,
  enfermedad_actual LONGTEXT NULL,
  tiempo_evolucion VARCHAR(100) NULL,
  sintomas_asociados_json LONGTEXT NULL,
  observaciones TEXT NULL,
  estatus TINYINT(1) NOT NULL DEFAULT 1,
  fecha_creacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  fecha_actualizacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  audit_usu_id VARCHAR(255) NULL,
  audit_ip VARCHAR(45) NULL,
  audit_dep_id VARCHAR(50) NULL,
  PRIMARY KEY (id),
  KEY idx_hea_solicitud (registro_solicitud_id),
  KEY idx_hea_paciente (paciente_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Tabla historia_examen_fisico: agregar evaluacion_neurologica_estado y lactante_evaluacion_activa (Slides 24-25)
SET @sql := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'historia_examen_fisico' AND COLUMN_NAME = 'evaluacion_neurologica_estado'),
  'SELECT 1',
  "ALTER TABLE historia_examen_fisico ADD COLUMN evaluacion_neurologica_estado VARCHAR(50) NULL DEFAULT 'Normal' AFTER neurologic_exam_overall"
));
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'historia_examen_fisico' AND COLUMN_NAME = 'lactante_evaluacion_activa'),
  'SELECT 1',
  'ALTER TABLE historia_examen_fisico ADD COLUMN lactante_evaluacion_activa TINYINT(1) NOT NULL DEFAULT 0 AFTER evaluacion_neurologica_estado'
));
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

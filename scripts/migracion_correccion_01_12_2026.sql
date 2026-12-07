-- ============================================================================
-- Migración: Correcciones 01.12.2026 (CORRECION 01.12.2026.pptx)
-- Base de Datos: pediatrico (MySQL)
-- Reglas: Sin FOREIGN KEY, sin UID, preservando auditoría y cero pérdida de datos.
-- ============================================================================

-- 1. Agregar columna para resultados de estudios cardiovasculares anormales previos (Slide 15)
--    Almacena un objeto JSON { "<ESTUDIO>": "<RESULTADO MAX 500 CHARS>" }
SET @col_exists := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'historia_antecedente'
    AND COLUMN_NAME = 'estudios_cv_resultados_json'
);

SET @sql_add_col := IF(
  @col_exists = 0,
  'ALTER TABLE historia_antecedente ADD COLUMN estudios_cv_resultados_json LONGTEXT NULL AFTER estudios_cv_anormales_json',
  'SELECT "estudios_cv_resultados_json ya existe" AS info'
);

PREPARE stmt_add_col FROM @sql_add_col;
EXECUTE stmt_add_col;
DEALLOCATE PREPARE stmt_add_col;

-- 2. Sincronizar cédula de representante -> cédula materna en pacientes No Cédulados
--    provenientes de Centro de Referencia que aún tenían cedula_madre_numero vacío (Slides 8-9)
UPDATE paciente
SET
  es_cedula_madre = 1,
  cedula_madre_prefijo = COALESCE(NULLIF(UPPER(TRIM(contacto_prefijo_documento)), ''), 'V'),
  cedula_madre_numero = LEFT(REGEXP_REPLACE(TRIM(contacto_numero_documento), '[^0-9]', ''), 8),
  numero_hijo = COALESCE(numero_hijo, 1)
WHERE estatus = 1
  AND LOWER(COALESCE(tipo_documento, '')) IN ('no_posee', 'no cédulado', 'no cedulado', 'sin documento')
  AND (numero_documento IS NULL OR TRIM(numero_documento) = '')
  AND (cedula_madre_numero IS NULL OR TRIM(cedula_madre_numero) = '')
  AND contacto_numero_documento IS NOT NULL
  AND LENGTH(REGEXP_REPLACE(TRIM(contacto_numero_documento), '[^0-9]', '')) BETWEEN 5 AND 8;

-- 3. Corregir número de historia clínica (HCIL) desfasado en pacientes sin cédula propia
--    cuando ya tienen cedula_madre_numero y numero_hijo válidos y el nuevo HCIL no colisiona (Slide 9)
UPDATE paciente p
LEFT JOIN paciente dup
  ON dup.numero_historia_clinica = CONCAT(
    CASE WHEN UPPER(COALESCE(p.cedula_madre_prefijo, 'V')) = 'E' THEN 'E' ELSE '' END,
    REGEXP_REPLACE(TRIM(p.cedula_madre_numero), '[^0-9]', ''),
    COALESCE(p.numero_hijo, 1),
    'R'
  )
  AND dup.id <> p.id
SET p.numero_historia_clinica = CONCAT(
  CASE WHEN UPPER(COALESCE(p.cedula_madre_prefijo, 'V')) = 'E' THEN 'E' ELSE '' END,
  REGEXP_REPLACE(TRIM(p.cedula_madre_numero), '[^0-9]', ''),
  COALESCE(p.numero_hijo, 1),
  'R'
)
WHERE p.estatus = 1
  AND LOWER(COALESCE(p.tipo_documento, '')) IN ('no_posee', 'no cédulado', 'no cedulado', 'sin documento')
  AND (p.numero_documento IS NULL OR TRIM(p.numero_documento) = '')
  AND p.cedula_madre_numero IS NOT NULL
  AND LENGTH(REGEXP_REPLACE(TRIM(p.cedula_madre_numero), '[^0-9]', '')) BETWEEN 5 AND 8
  AND dup.id IS NULL
  AND p.numero_historia_clinica <> CONCAT(
    CASE WHEN UPPER(COALESCE(p.cedula_madre_prefijo, 'V')) = 'E' THEN 'E' ELSE '' END,
    REGEXP_REPLACE(TRIM(p.cedula_madre_numero), '[^0-9]', ''),
    COALESCE(p.numero_hijo, 1),
    'R'
  );

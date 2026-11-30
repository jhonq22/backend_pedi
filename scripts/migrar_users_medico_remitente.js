const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const pool = require('../config/db');

async function ensureColumn(conn, table, col, ddl) {
  const [rows] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, col]
  );
  if (rows.length === 0) {
    await conn.query(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    console.log(`Columna agregada: ${table}.${col}`);
  } else {
    console.log(`Columna ya existe: ${table}.${col}`);
  }
}

async function migrate() {
  const conn = await pool.getConnection();
  try {
    console.log('Iniciando migración: columna medico_nombre en users...');
    await ensureColumn(conn, 'users', 'medico_nombre', 'medico_nombre VARCHAR(150) NULL AFTER nombres');
    await ensureColumn(conn, 'users', 'cedula', 'cedula VARCHAR(20) NULL AFTER medico_nombre');
    await ensureColumn(conn, 'users', 'especialidad', 'especialidad VARCHAR(100) NULL AFTER cedula');
    await ensureColumn(conn, 'users', 'especialidad_otra', 'especialidad_otra VARCHAR(150) NULL AFTER especialidad');
    await ensureColumn(conn, 'users', 'registro_mms', 'registro_mms VARCHAR(80) NULL AFTER especialidad_otra');
    await ensureColumn(conn, 'users', 'registro_cm', 'registro_cm VARCHAR(80) NULL AFTER registro_mms');
    console.log('Migración de users completada.');
  } finally {
    conn.release();
    await pool.end();
  }
}

migrate()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Error en migración users:', err);
    process.exit(1);
  });

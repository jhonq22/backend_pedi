const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const pool = require('../config/db');

const splitDosPartes = (raw) => {
  const clean = String(raw || '').trim().replace(/\s+/g, ' ').toUpperCase();
  if (!clean) return { primero: null, segundo: null };
  const idx = clean.indexOf(' ');
  if (idx === -1) return { primero: clean.slice(0, 60), segundo: null };
  return {
    primero: clean.slice(0, idx).slice(0, 60),
    segundo: clean.slice(idx + 1).trim().slice(0, 60) || null
  };
};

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
    console.log('Iniciando migración de nombres separados para Padre, Madre o Representante...');

    await ensureColumn(conn, 'paciente', 'contacto_primer_nombre', 'contacto_primer_nombre VARCHAR(60) NULL AFTER contacto_nombres');
    await ensureColumn(conn, 'paciente', 'contacto_segundo_nombre', 'contacto_segundo_nombre VARCHAR(60) NULL AFTER contacto_primer_nombre');
    await ensureColumn(conn, 'paciente', 'contacto_primer_apellido', 'contacto_primer_apellido VARCHAR(60) NULL AFTER contacto_apellidos');
    await ensureColumn(conn, 'paciente', 'contacto_segundo_apellido', 'contacto_segundo_apellido VARCHAR(60) NULL AFTER contacto_primer_apellido');

    await ensureColumn(conn, 'paciente_contacto_responsable', 'primer_nombre', 'primer_nombre VARCHAR(60) NULL AFTER nombres');
    await ensureColumn(conn, 'paciente_contacto_responsable', 'segundo_nombre', 'segundo_nombre VARCHAR(60) NULL AFTER primer_nombre');
    await ensureColumn(conn, 'paciente_contacto_responsable', 'primer_apellido', 'primer_apellido VARCHAR(60) NULL AFTER apellidos');
    await ensureColumn(conn, 'paciente_contacto_responsable', 'segundo_apellido', 'segundo_apellido VARCHAR(60) NULL AFTER primer_apellido');

    // Backfill en paciente
    const [pacs] = await conn.query(
      `SELECT id, contacto_nombres, contacto_apellidos,
              contacto_primer_nombre, contacto_segundo_nombre,
              contacto_primer_apellido, contacto_segundo_apellido
       FROM paciente`
    );
    for (const p of pacs) {
      const nom = splitDosPartes(p.contacto_nombres);
      const ape = splitDosPartes(p.contacto_apellidos);
      const p1 = p.contacto_primer_nombre || nom.primero;
      const p2 = p.contacto_segundo_nombre || nom.segundo;
      const a1 = p.contacto_primer_apellido || ape.primero;
      const a2 = p.contacto_segundo_apellido || ape.segundo;
      if (p1 || p2 || a1 || a2) {
        await conn.query(
          `UPDATE paciente
           SET contacto_primer_nombre = ?, contacto_segundo_nombre = ?,
               contacto_primer_apellido = ?, contacto_segundo_apellido = ?
           WHERE id = ?`,
          [p1, p2, a1, a2, p.id]
        );
      }
    }

    // Backfill en paciente_contacto_responsable
    const [contacts] = await conn.query(
      `SELECT id, nombres, apellidos, primer_nombre, segundo_nombre, primer_apellido, segundo_apellido
       FROM paciente_contacto_responsable`
    );
    for (const c of contacts) {
      const nom = splitDosPartes(c.nombres);
      const ape = splitDosPartes(c.apellidos);
      const p1 = c.primer_nombre || nom.primero;
      const p2 = c.segundo_nombre || nom.segundo;
      const a1 = c.primer_apellido || ape.primero;
      const a2 = c.segundo_apellido || ape.segundo;
      if (p1 || p2 || a1 || a2) {
        await conn.query(
          `UPDATE paciente_contacto_responsable
           SET primer_nombre = ?, segundo_nombre = ?,
               primer_apellido = ?, segundo_apellido = ?
           WHERE id = ?`,
          [p1, p2, a1, a2, c.id]
        );
      }
    }

    console.log('Migración de nombres de representante completada.');
  } finally {
    conn.release();
    await pool.end();
  }
}

migrate()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Error en migración representante:', err);
    process.exit(1);
  });

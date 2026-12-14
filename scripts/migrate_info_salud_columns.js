// backend/scripts/migrate_info_salud_columns.js
const db = require('../config/db');

async function run() {
    const [cols] = await db.query('SHOW COLUMNS FROM registro_solicitud');
    const names = cols.map((c) => c.Field);

    if (!names.includes('actualizado_info_salud')) {
        await db.query(
            'ALTER TABLE registro_solicitud ADD COLUMN actualizado_info_salud TINYINT(1) NOT NULL DEFAULT 0 AFTER estado_referencia'
        );
        console.log('Columna actualizado_info_salud agregada a registro_solicitud.');
    } else {
        console.log('Columna actualizado_info_salud ya existe.');
    }

    if (!names.includes('fecha_actualizacion_info_salud')) {
        await db.query(
            'ALTER TABLE registro_solicitud ADD COLUMN fecha_actualizacion_info_salud DATETIME NULL AFTER actualizado_info_salud'
        );
        console.log('Columna fecha_actualizacion_info_salud agregada a registro_solicitud.');
    } else {
        console.log('Columna fecha_actualizacion_info_salud ya existe.');
    }

    await db.query(
        "UPDATE registro_solicitud SET centro_origen_nombre = TRIM(BOTH '\n' FROM TRIM(BOTH '\r' FROM TRIM(centro_origen_nombre))) WHERE centro_origen_nombre IS NOT NULL"
    );

    const [check] = await db.query("SHOW COLUMNS FROM registro_solicitud LIKE '%info_salud%'");
    console.log('Columnas verificadas:', check);
    process.exit(0);
}

run().catch((err) => {
    console.error('Error en migración:', err);
    process.exit(1);
});

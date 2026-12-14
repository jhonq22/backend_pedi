// backend/scripts/migrate_epi12_solicitud.js
const db = require('../config/db');

async function run() {
    const [cols] = await db.query('SHOW COLUMNS FROM registro_solicitud');
    const existing = new Set(cols.map((c) => c.Field));

    const alterParts = [];

    if (!existing.has('medico_adjunto')) {
        alterParts.push('ADD COLUMN medico_adjunto VARCHAR(150) NULL DEFAULT NULL AFTER medico_nombre_completo');
    }
    if (!existing.has('epi_ingreso')) {
        alterParts.push('ADD COLUMN epi_ingreso TINYINT(1) NOT NULL DEFAULT 0 AFTER observacion_general');
    }
    if (!existing.has('epi_programacion')) {
        alterParts.push('ADD COLUMN epi_programacion TINYINT(1) NOT NULL DEFAULT 0 AFTER epi_ingreso');
    }
    if (!existing.has('epi_primera_vez')) {
        alterParts.push('ADD COLUMN epi_primera_vez TINYINT(1) NOT NULL DEFAULT 0 AFTER epi_programacion');
    }
    if (!existing.has('epi_sucesiva')) {
        alterParts.push('ADD COLUMN epi_sucesiva TINYINT(1) NOT NULL DEFAULT 0 AFTER epi_primera_vez');
    }
    if (!existing.has('epi_electro')) {
        alterParts.push('ADD COLUMN epi_electro TINYINT(1) NOT NULL DEFAULT 0 AFTER epi_sucesiva');
    }
    if (!existing.has('epi_eco')) {
        alterParts.push('ADD COLUMN epi_eco TINYINT(1) NOT NULL DEFAULT 0 AFTER epi_electro');
    }

    if (alterParts.length > 0) {
        const sql = `ALTER TABLE registro_solicitud\n  ${alterParts.join(',\n  ')};`;
        console.log('Ejecutando SQL:\n' + sql);
        await db.query(sql);
        console.log('Columnas agregadas exitosamente.');
    } else {
        console.log('Todas las columnas EPI-12 ya existen en registro_solicitud.');
    }

    // Sincronizar registros existentes según tipo_cita_id (1 = Primera vez, 2 = Control/Sucesiva)
    await db.query(
        'UPDATE registro_solicitud SET epi_primera_vez = 1, epi_sucesiva = 0 WHERE tipo_cita_id = 1 AND epi_primera_vez = 0 AND epi_sucesiva = 0'
    );
    await db.query(
        'UPDATE registro_solicitud SET epi_primera_vez = 0, epi_sucesiva = 1 WHERE tipo_cita_id = 2 AND epi_primera_vez = 0 AND epi_sucesiva = 0'
    );

    const [verified] = await db.query(
        "SHOW COLUMNS FROM registro_solicitud WHERE Field IN ('medico_adjunto','epi_ingreso','epi_programacion','epi_primera_vez','epi_sucesiva','epi_electro','epi_eco')"
    );
    console.log('Columnas verificadas en registro_solicitud:', verified);
    process.exit(0);
}

run().catch((err) => {
    console.error('Error en migración EPI-12:', err);
    process.exit(1);
});

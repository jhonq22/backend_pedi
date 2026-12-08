// backend/scripts/test_correccion_07_12_2026_e2e.js
// Suite E2E contra el servidor en ejecución (http://127.0.0.1:3000) y MySQL pediatrico
// Valida todas las correcciones de CORRECCIONES HISTORIA CLÍNICA 07.12.2026_2.pptx

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const http = require('http');
const assert = require('assert');
const jwt = require('jsonwebtoken');
const db = require('../config/db');

const PORT = Number(process.env.PORT || 3000);
const SECRET = process.env.JWT_SECRET || 'secret_key_123';

const reqJson = (method, urlPath, token = null, body = null) =>
  new Promise((resolve, reject) => {
    const data = body !== null && body !== undefined ? JSON.stringify(body) : null;
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (data !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }

    const req = http.request(
      { hostname: '127.0.0.1', port: PORT, path: urlPath, method, headers },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode, body: raw });
          }
        });
      }
    );
    req.on('error', reject);
    if (data !== null) req.write(data);
    req.end();
  });

const results = [];
const runTest = async (name, fn) => {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    results.push({ name, ok: true });
  } catch (err) {
    console.error(`  [FAIL] ${name}: ${err.message}`);
    results.push({ name, ok: false, error: err.message });
  }
};

(async () => {
  const cleanup = {
    solicitudIds: [],
    pacienteIds: [],
    referenciaIds: []
  };

  try {
    console.log('\n=== QA E2E: CORRECCIONES HISTORIA CLÍNICA 07.12.2026 ===\n');

    // 1. Verificar usuarios de los 4 roles y generar tokens firmados con sus datos reales
    const [users] = await db.query(
      `SELECT id, usuario, rol_id, centro_salud_id, medico_nombre, especialidad
       FROM users
       WHERE usuario IN ('referencia@yopmail.com','redenlace@yopmail.com','informacionsalud@yopmail.com','consulta@yopmail.com')`
    );
    const byEmail = Object.fromEntries(users.map((u) => [u.usuario.toLowerCase(), u]));

    const mkTok = (email, fallbackRol) => {
      const u = byEmail[email] || { id: 1, usuario: email, rol_id: fallbackRol, centro_salud_id: 1 };
      return jwt.sign(
        { id: u.id, usuario: u.usuario, rol_id: u.rol_id, centro_salud_id: u.centro_salud_id || 1 },
        SECRET,
        { expiresIn: '1h' }
      );
    };

    const tokRef = mkTok('referencia@yopmail.com', 6);
    const tokRed = mkTok('redenlace@yopmail.com', 2);
    const tokInfo = mkTok('informacionsalud@yopmail.com', 3);
    const tokConsulta = mkTok('consulta@yopmail.com', 4);

    // T1: Integridad de esquema MySQL (nueva tabla sin FK ni uid, columnas de auditoría presentes, y columnas nuevas en antecedentes y examen físico)
    await runTest('BD: esquema sin FOREIGN KEY ni uid en tabla nueva y columnas agregadas presentes', async () => {
      const [fks] = await db.query(
        `SELECT TABLE_NAME, CONSTRAINT_NAME
         FROM information_schema.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = DATABASE()
           AND REFERENCED_TABLE_NAME IS NOT NULL
           AND TABLE_NAME = 'historia_enfermedad_actual'`
      );
      assert.strictEqual(fks.length, 0, `historia_enfermedad_actual no debe tener FKs: ${JSON.stringify(fks)}`);

      const [eaCols] = await db.query('SHOW COLUMNS FROM historia_enfermedad_actual');
      const eaNames = eaCols.map((c) => c.Field);
      assert(!eaNames.includes('uid'), 'historia_enfermedad_actual no debe tener columna uid');
      for (const reqCol of ['id', 'paciente_id', 'registro_solicitud_id', 'motivo_consulta', 'enfermedad_actual', 'tiempo_evolucion', 'sintomas_asociados_json', 'observaciones', 'audit_usu_id', 'audit_ip', 'audit_dep_id']) {
        assert(eaNames.includes(reqCol), `Falta columna ${reqCol} en historia_enfermedad_actual`);
      }

      const [antCols] = await db.query('SHOW COLUMNS FROM historia_antecedente');
      const antNames = antCols.map((c) => c.Field);
      for (const reqCol of ['endocarditis_infecciosa', 'endocarditis_fecha_inicio', 'endocarditis_edad_valor', 'endocarditis_edad_unidad', 'endocarditis_estructura_afectada', 'endocarditis_antibioticoterapia']) {
        assert(antNames.includes(reqCol), `Falta columna ${reqCol} en historia_antecedente`);
      }

      const [efCols] = await db.query('SHOW COLUMNS FROM historia_examen_fisico');
      const efNames = efCols.map((c) => c.Field);
      assert(efNames.includes('evaluacion_neurologica_estado'), 'Falta evaluacion_neurologica_estado');
      assert(efNames.includes('lactante_evaluacion_activa'), 'Falta lactante_evaluacion_activa');
    });

    // T2: Catálogos activos (Slides 1 y 22)
    await runTest('Catálogos: Sin documento desactivado y Trisomías deduplicadas', async () => {
      const resRef = await reqJson('GET', '/api/referencias/catalogos', tokRef);
      assert.strictEqual(resRef.status, 200, `Status /api/referencias/catalogos: ${resRef.status}`);
      const tiposDoc = (resRef.body?.catalogos?.tipo_documento_referencia || []).map((x) => String(x.nombre || x).trim().toLowerCase());
      assert(!tiposDoc.includes('sin documento'), `Sin documento sigue activo: ${JSON.stringify(tiposDoc)}`);
      assert(tiposDoc.some((t) => t.includes('cédula') || t.includes('cedula')), `Falta Cédula en ${JSON.stringify(tiposDoc)}`);
      assert(tiposDoc.some((t) => t.includes('no cédulado') || t.includes('no cedulado')), `Falta No Cédulado en ${JSON.stringify(tiposDoc)}`);
      assert(tiposDoc.includes('pasaporte'), `Falta Pasaporte en ${JSON.stringify(tiposDoc)}`);

      const resCat = await reqJson('GET', '/api/catalogos', tokConsulta);
      assert.strictEqual(resCat.status, 200, `Status /api/catalogos: ${resCat.status}`);
      const listas = resCat.body?.catalogos || resCat.body?.data?.listas || resCat.body?.data || {};
      const sindromesArr = listas.sindrome_genetico || [];
      const sindromes = sindromesArr.map((x) => String(x.nombre || x).trim());
      assert(sindromes.length > 0, 'Catálogo sindrome_genetico vacío');
      for (const base of ['Trisomía 13', 'Trisomía 18', 'Trisomía 21']) {
        const matches = sindromes.filter((s) => s.toLowerCase().startsWith(base.toLowerCase()));
        assert.strictEqual(matches.length, 1, `Duplicado detectado para ${base}: ${JSON.stringify(matches)}`);
      }
    });

    // T3: DPT Parroquias dependiente (Slide 4)
    let estadoTest = 'Distrito Capital';
    let municipioTest = 'Libertador';
    let parroquiaTest = '';
    await runTest('DPT: consulta en cascada Estados -> Municipios -> Parroquias retorna opciones', async () => {
      const estRes = await reqJson('GET', '/api/dpt/estados', tokRef);
      assert.strictEqual(estRes.status, 200, `Status DPT estados: ${estRes.status}`);
      const estados = estRes.body?.data || [];
      assert(estados.length > 0, 'DPT estados vacío');
      estadoTest = estados[0].estado;

      const munRes = await reqJson('GET', `/api/dpt/municipios/${estados[0].id_estado}`, tokRef);
      assert.strictEqual(munRes.status, 200, `Status DPT municipios: ${munRes.status}`);
      const municipios = munRes.body?.data || [];
      assert(municipios.length > 0, 'DPT municipios vacío');
      municipioTest = municipios[0].municipio;

      const parRes = await reqJson('GET', `/api/dpt/parroquias/${municipios[0].id_municipio}`, tokRef);
      assert.strictEqual(parRes.status, 200, `Status DPT parroquias: ${parRes.status}`);
      const parroquias = parRes.body?.data || [];
      assert(Array.isArray(parroquias) && parroquias.length > 0, 'DPT parroquias devolvió vacío');
      parroquiaTest = parroquias[0].parroquia;
    });

    // T4: Centro de Referencia -> Precarga con domicilio_parroquia + Red de Enlace preload de diagnostico_motivo (Slides 1-5)
    let createdSolId = null;
    let createdPacId = null;
    const uniqueDoc = String(88000000 + Math.floor(Math.random() * 999999));

    await runTest('Referencia + Red de Enlace: guarda domicilio_parroquia y precarga diagnostico_motivo', async () => {
      const payload = {
        tipo_documento_referencia: 'Cédula',
        prefijo_documento: 'V',
        numero_documento: uniqueDoc,
        primer_nombre: 'VALENTINA',
        primer_apellido: 'PRUEBAQA',
        fecha_nacimiento: '2025-06-15',
        sexo_id: 2,
        sexo_nombre: 'Femenino',
        nacionalidades: ['Venezolana'],
        pais_nacimiento: 'Venezuela',
        estado_nacimiento: estadoTest,
        domicilio_estado: estadoTest,
        domicilio_municipio: municipioTest,
        domicilio_parroquia: parroquiaTest,
        domicilio_direccion: 'AV PRINCIPAL QA 123',
        contacto_parentesco: 'Madre',
        contacto_nacionalidad: 'Venezolana',
        contacto_prefijo_documento: 'V',
        contacto_documento: '19876543',
        contacto_primer_nombre: 'MARIA',
        contacto_primer_apellido: 'PRUEBAQA',
        contacto_telefono_principal: '04141234567',
        centro_referencia: 'HOSPITAL QA REGIONAL',
        medico_remitente: 'DR QA TEST',
        especialidad_remitente: 'PEDIATRÍA',
        fecha_referencia: '2026-12-07',
        motivo_referencia: 'Evaluación por sospecha de cardiopatía congénita',
        dx_cardiologico_texto: 'SOSPECHA DE CIV PERIMEMBRANOSA QA',
        prioridad: 'Electiva',
        estatus_solicitud: 'Enviada'
      };

      const createRes = await reqJson('POST', '/api/referencias/precarga', tokRef, payload);
      assert(createRes.status === 200 || createRes.status === 201, `Error creando precarga (${createRes.status}): ${JSON.stringify(createRes.body)}`);
      const d = createRes.body?.data || {};
      createdSolId = d.registro_solicitud_id || d.solicitud_id || d.id;
      createdPacId = d.paciente_id;
      assert(createdSolId, `No se devolvió registro_solicitud_id: ${JSON.stringify(createRes.body)}`);
      cleanup.solicitudIds.push(createdSolId);
      if (createdPacId) cleanup.pacienteIds.push(createdPacId);
      if (d.referencia_id) cleanup.referenciaIds.push(d.referencia_id);

      // Consultar desde rol Red de Enlace
      const getRes = await reqJson('GET', `/api/referencias/precarga/${createdSolId}`, tokRed);
      assert.strictEqual(getRes.status, 200, `Error GET precarga Red de Enlace: ${getRes.status}`);
      const refData = getRes.body?.data || {};
      assert.strictEqual(
        String(refData.domicilio_parroquia || '').toUpperCase(),
        String(parroquiaTest).toUpperCase(),
        `Parroquia no persistió: esperado "${parroquiaTest}", recibido "${refData.domicilio_parroquia}"`
      );
      assert.strictEqual(
        String(refData.diagnostico_motivo || '').toUpperCase(),
        'SOSPECHA DE CIV PERIMEMBRANOSA QA',
        `diagnostico_motivo no hizo fallback a dx_cardiologico_texto: "${refData.diagnostico_motivo}"`
      );
    });

    // T5: Información de Salud (/api/pacientes y /api/pacientes/:id) (Slides 8, 17)
    await runTest('Información de Salud: /api/pacientes devuelve fecha_cita, HCIL sin V- y edad_texto limpia', async () => {
      const listRes = await reqJson('GET', '/api/pacientes?limit=20', tokInfo);
      assert.strictEqual(listRes.status, 200, `Status /api/pacientes: ${listRes.status}`);
      const rows = listRes.body?.data || [];
      assert(rows.length > 0, 'Listado de pacientes vacío');
      const target = rows.find((r) => Number(r.id) === Number(createdPacId)) || rows[0];
      assert('fecha_cita' in target, 'Falta campo fecha_cita en /api/pacientes');
      assert('prefijo_documento' in target, 'Falta prefijo_documento en /api/pacientes');
      assert(!String(target.numero_historia_clinica || '').startsWith('V-'), `HCIL aún tiene prefijo V-: ${target.numero_historia_clinica}`);
      assert(typeof target.edad_texto === 'string' && !target.edad_texto.startsWith('{'), `edad_texto inválida: ${target.edad_texto}`);

      const detRes = await reqJson('GET', `/api/pacientes/${createdPacId}`, tokConsulta);
      assert.strictEqual(detRes.status, 200, `Status /api/pacientes/:id: ${detRes.status}`);
      const p = detRes.body?.data || {};
      assert(p.nombre_completo && p.nombre_completo.includes('VALENTINA'), `nombre_completo ausente: ${p.nombre_completo}`);
      assert(typeof p.edad_texto === 'string' && !p.edad_texto.includes('{'), `edad_texto en ficha es JSON crudo: ${p.edad_texto}`);
      assert(!String(p.numero_historia_clinica || '').startsWith('V-'), `HCIL en ficha con V-: ${p.numero_historia_clinica}`);
    });

    // T6: EPI 12 (/api/epi12/consulta-diaria) (Slides 10-11)
    await runTest('EPI 12: /api/epi12/consulta-diaria devuelve fecha_cita y HCIL sin V-', async () => {
      const res = await reqJson('GET', '/api/epi12/consulta-diaria', tokInfo);
      assert.strictEqual(res.status, 200, `Status EPI 12: ${res.status}`);
      const rows = res.body?.data || [];
      if (rows.length > 0) {
        assert('fecha_cita' in rows[0], 'Falta fecha_cita en EPI 12');
        assert(!String(rows[0].numero_historia_clinica || '').startsWith('V-'), `HCIL EPI 12 con V-: ${rows[0].numero_historia_clinica}`);
      }
    });

    // T7: Agenda Consulta (/api/agenda) (Slides 12-17)
    await runTest('Consulta Agenda: /api/agenda devuelve fecha_cita, HCIL limpio, prefijo_documento y edad_texto', async () => {
      const res = await reqJson('GET', '/api/agenda?todas=true', tokConsulta);
      assert.strictEqual(res.status, 200, `Status /api/agenda: ${res.status}`);
      const rows = res.body?.data || [];
      assert(rows.length > 0, 'Agenda vacía');
      const target = rows.find((r) => Number(r.id) === Number(createdSolId)) || rows[0];
      assert('fecha_cita' in target, 'Falta fecha_cita en /api/agenda');
      assert('prefijo_documento' in target, 'Falta prefijo_documento en /api/agenda');
      assert('fecha_nacimiento' in target, 'Falta fecha_nacimiento en /api/agenda');
      assert(!String(target.numero_historia_clinica || '').startsWith('V-'), `HCIL Agenda con V-: ${target.numero_historia_clinica}`);
      assert(typeof target.edad_texto === 'string' && !target.edad_texto.includes('{'), `edad_texto Agenda inválida: ${target.edad_texto}`);
    });

    // T8: Submódulo Enfermedad Actual CRUD completo (Slide 18)
    await runTest('Consulta: CRUD completo /api/solicitudes/:id/enfermedad-actual', async () => {
      const saveRes = await reqJson('POST', `/api/solicitudes/${createdSolId}/enfermedad-actual`, tokConsulta, {
        paciente_id: createdPacId,
        motivo_consulta: 'SOPLO CARDIACO EN CONTROL PEDIATRICO',
        tiempo_evolucion: '2 SEMANAS',
        enfermedad_actual: 'PACIENTE LACTANTE CON CANSANCIO AL ALIMENTARSE Y DIAFORESIS CEFALICA.',
        sintomas_asociados: ['DISNEA', 'DIAFORESIS', 'FATIGA AL ALIMENTARSE'],
        observaciones: 'REFERIDA PARA ECOCARDIOGRAMA'
      });
      assert.strictEqual(saveRes.status, 200, `Error guardando Enfermedad Actual (${saveRes.status}): ${JSON.stringify(saveRes.body)}`);
      assert(saveRes.body?.data?.id, 'No retornó ID de historia_enfermedad_actual');

      const getRes = await reqJson('GET', `/api/solicitudes/${createdSolId}/enfermedad-actual`, tokConsulta);
      assert.strictEqual(getRes.status, 200);
      assert.strictEqual(getRes.body?.data?.motivo_consulta, 'SOPLO CARDIACO EN CONTROL PEDIATRICO');
      assert.strictEqual(getRes.body?.data?.tiempo_evolucion, '2 SEMANAS');
      assert(Array.isArray(getRes.body?.data?.sintomas_asociados) && getRes.body.data.sintomas_asociados.length === 3);

      const updRes = await reqJson('PUT', `/api/solicitudes/${createdSolId}/enfermedad-actual`, tokConsulta, {
        paciente_id: createdPacId,
        motivo_consulta: 'SOPLO CARDIACO ACTUALIZADO',
        tiempo_evolucion: '3 SEMANAS',
        enfermedad_actual: 'EVOLUCION ACTUALIZADA EN PRUEBA E2E',
        sintomas_asociados: ['DISNEA', 'CIANOSIS'],
        observaciones: 'ACTUALIZADO'
      });
      assert.strictEqual(updRes.status, 200);
      assert.strictEqual(updRes.body?.data?.motivo_consulta, 'SOPLO CARDIACO ACTUALIZADO');
    });

    // T9: Antecedentes con Endocarditis Infecciosa + validación 250/500 chars (Slide 21)
    await runTest('Consulta: Antecedentes guarda Endocarditis Infecciosa y valida longitudes 250/500', async () => {
      // Validación > 250 en estructura afectada debe retornar 400
      const badRes = await reqJson('POST', `/api/solicitudes/${createdSolId}/antecedentes`, tokConsulta, {
        paciente_id: createdPacId,
        endocarditis_infecciosa: 'Sí',
        endocarditis_estructura_afectada: 'A'.repeat(260)
      });
      assert.strictEqual(badRes.status, 400, `Se esperaba 400 para estructura >250 chars, recibido ${badRes.status}`);

      // Guardado válido
      const okRes = await reqJson('POST', `/api/solicitudes/${createdSolId}/antecedentes`, tokConsulta, {
        paciente_id: createdPacId,
        complicaciones_gestacionales: 'No',
        complicaciones_neonatales: 'No',
        cardiopatia_congenita: 'Sí',
        kawasaki: 'No',
        fiebre_reumatica: 'No',
        endocarditis_infecciosa: 'Sí',
        endocarditis_fecha_inicio: '2026-05-10',
        endocarditis_edad_valor: 11,
        endocarditis_edad_unidad: 'Meses',
        endocarditis_estructura_afectada: 'VALVULA TRICUSPIDE Y SEPTUM INTERVENTRICULAR',
        endocarditis_antibioticoterapia: 'VANCOMICINA + GENTAMICINA IV POR 6 SEMANAS'
      });
      assert(okRes.status === 200 || okRes.status === 201, `Error guardando Antecedentes (${okRes.status}): ${JSON.stringify(okRes.body)}`);

      const getRes = await reqJson('GET', `/api/solicitudes/${createdSolId}/antecedentes`, tokConsulta);
      assert.strictEqual(getRes.status, 200);
      const ant = getRes.body?.data?.antecedente || {};
      assert.strictEqual(ant.endocarditis_infecciosa, 'Sí');
      assert.strictEqual(Number(ant.endocarditis_edad_valor), 11);
      assert.strictEqual(ant.endocarditis_edad_unidad, 'Meses');
      assert.strictEqual(ant.endocarditis_estructura_afectada, 'VALVULA TRICUSPIDE Y SEPTUM INTERVENTRICULAR');
      assert.strictEqual(ant.endocarditis_antibioticoterapia, 'VANCOMICINA + GENTAMICINA IV POR 6 SEMANAS');
    });

    // T10: Examen Físico con evaluacion_neurologica_estado y lactante_evaluacion_activa (Slides 24-25)
    await runTest('Consulta: Examen Físico persiste evaluacion_neurologica_estado y lactante_evaluacion_activa', async () => {
      const saveNormal = await reqJson('POST', `/api/solicitudes/${createdSolId}/examen-fisico`, tokConsulta, {
        paciente_id: createdPacId,
        registro_solicitud_id: createdSolId,
        peso_kg: 9.2,
        talla_cm: 74,
        frecuencia_cardiaca: 120,
        frecuencia_respiratoria: 28,
        evaluacion_neurologica_estado: 'Normal',
        lactante_evaluacion_activa: 1,
        perimetro_cefalico_cm: 44.5,
        fontanela_anterior: 'Normotensa'
      });
      assert(saveNormal.status === 200 || saveNormal.status === 201, `Error Examen Físico Normal (${saveNormal.status}): ${JSON.stringify(saveNormal.body)}`);

      let getRes = await reqJson('GET', `/api/solicitudes/${createdSolId}/examen-fisico`, tokConsulta);
      assert.strictEqual(getRes.status, 200);
      let ef = (getRes.body?.data || [])[0] || {};
      assert.strictEqual(ef.evaluacion_neurologica_estado, 'Normal');
      assert.strictEqual(Number(ef.lactante_evaluacion_activa), 1);

      // Cambiar a Alterado
      const saveAlt = await reqJson('POST', `/api/solicitudes/${createdSolId}/examen-fisico`, tokConsulta, {
        paciente_id: createdPacId,
        registro_solicitud_id: createdSolId,
        peso_kg: 9.2,
        talla_cm: 74,
        frecuencia_cardiaca: 120,
        frecuencia_respiratoria: 28,
        evaluacion_neurologica_estado: 'Alterado',
        lactante_evaluacion_activa: 1,
        nivel_conciencia: 'Somnoliento'
      });
      assert(saveAlt.status === 200 || saveAlt.status === 201, `Error Examen Físico Alterado (${saveAlt.status})`);

      getRes = await reqJson('GET', `/api/solicitudes/${createdSolId}/examen-fisico`, tokConsulta);
      ef = (getRes.body?.data || [])[0] || {};
      assert.strictEqual(ef.evaluacion_neurologica_estado, 'Alterado');
      assert.strictEqual(ef.neurologic_exam_overall, 'Alterado');
      assert.strictEqual(Number(ef.lactante_evaluacion_activa), 1);
    });

    const passed = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n=== RESUMEN E2E 07.12.2026: ${passed}/${results.length} PASS, ${failed} FAIL ===\n`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    // Limpieza total de registros temporales QA
    try {
      for (const solId of cleanup.solicitudIds) {
        await db.query('DELETE FROM historia_enfermedad_actual WHERE registro_solicitud_id = ?', [solId]);
        await db.query('DELETE FROM historia_antecedente WHERE registro_solicitud_id = ?', [solId]);
        await db.query('DELETE FROM historia_examen_fisico WHERE registro_solicitud_id = ?', [solId]);
        await db.query('DELETE FROM referencia_cirugia_previa WHERE registro_solicitud_id = ?', [solId]);
        await db.query('DELETE FROM referencia_documento WHERE registro_solicitud_id = ?', [solId]);
        await db.query('DELETE FROM referencia_historial WHERE registro_solicitud_id = ?', [solId]);
        await db.query('DELETE FROM referencia_evaluacion WHERE registro_solicitud_id = ?', [solId]);
        await db.query('DELETE FROM registro_solicitud WHERE id = ?', [solId]);
      }
      for (const pacId of cleanup.pacienteIds) {
        await db.query('DELETE FROM paciente_contacto_responsable WHERE paciente_id = ?', [pacId]);
        await db.query('DELETE FROM paciente WHERE id = ?', [pacId]);
      }
      console.log('  [CLEANUP] Registros temporales eliminados correctamente.');
    } catch (cleanErr) {
      console.error('  [CLEANUP WARN]', cleanErr.message);
    }
    process.exit(process.exitCode || 0);
  }
})();

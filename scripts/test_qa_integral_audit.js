// backend/scripts/test_qa_integral_audit.js
const path = require('path');
const fs = require('fs');
const http = require('http');
const assert = require('assert');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const db = require('../config/db');

const API_HOST = '127.0.0.1';
const API_PORT = Number(process.env.PORT || 3000);

const reqHttp = (method, urlPath, token = null, body = null) =>
  new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: API_HOST,
        port: API_PORT,
        path: urlPath,
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {})
        }
      },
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
    if (data) req.write(data);
    req.end();
  });

const reqMultipart = (urlPath, token, fieldName, filename, mimeType, buf, extraFields = {}) =>
  new Promise((resolve, reject) => {
    const boundary = '----QABound' + Date.now() + Math.random().toString(16).slice(2);
    const chunks = [];
    for (const [k, v] of Object.entries(extraFields)) {
      if (v === undefined || v === null) continue;
      chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    }
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: ${mimeType}\r\n\r\n`
      )
    );
    chunks.push(buf);
    chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
    const payload = Buffer.concat(chunks);

    const req = http.request(
      {
        hostname: API_HOST,
        port: API_PORT,
        path: urlPath,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': payload.length
        }
      },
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
    req.write(payload);
    req.end();
  });

// Verificar lógica exacta de front/src/helpers/request.js
function verifyRequestInterceptorRules() {
  const reqSrc = fs.readFileSync(path.resolve(__dirname, '../../front/src/helpers/request.js'), 'utf8');
  assert(reqSrc.includes('val instanceof FormData'), 'request.js debe excluir FormData');
  const keyMatch = reqSrc.match(/const KEY_EXCLUSION_REGEX = (\/.*\/i);/);
  const valMatch = reqSrc.match(/const VAL_EXCLUSION_REGEX = (\/.*\/i);/);
  assert(keyMatch && valMatch, 'Regexes de exclusión presentes en request.js');
  const KEY_EXCLUSION_REGEX = eval(keyMatch[1]);
  const VAL_EXCLUSION_REGEX = eval(valMatch[1]);
  const shouldSkipKey = (k) => !!(k && KEY_EXCLUSION_REGEX.test(String(k)));
  const toUpperRecursive = (value, keyName = '') => {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') {
      if (shouldSkipKey(keyName) || VAL_EXCLUSION_REGEX.test(value.trim())) return value;
      return value.toUpperCase();
    }
    if (typeof value !== 'object' || value instanceof FormData || value instanceof Date) return value;
    if (Array.isArray(value)) return value.map((x) => toUpperRecursive(x, keyName));
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = shouldSkipKey(k) ? v : toUpperRecursive(v, k);
    return out;
  };
  const sample = toUpperRecursive({
    primer_nombre: 'ana maría',
    password: 'SecretPass123!',
    correo_electronico: 'test@Example.com',
    representante_email: 'padre@Example.com',
    usuario: 'referencia@yopmail.com',
    fecha_nacimiento: '2021-04-10',
    ruta_archivo: '/uploads/evaluaciones_realizados/test.pdf',
    archivo_url: 'https://example.org/doc.pdf',
    observacion: 'paciente estable'
  });
  assert.strictEqual(sample.primer_nombre, 'ANA MARÍA');
  assert.strictEqual(sample.password, 'SecretPass123!');
  assert.strictEqual(sample.correo_electronico, 'test@Example.com');
  assert.strictEqual(sample.representante_email, 'padre@Example.com');
  assert.strictEqual(sample.usuario, 'referencia@yopmail.com');
  assert.strictEqual(sample.fecha_nacimiento, '2021-04-10');
  assert.strictEqual(sample.ruta_archivo, '/uploads/evaluaciones_realizados/test.pdf');
  assert.strictEqual(sample.archivo_url, 'https://example.org/doc.pdf');
  assert.strictEqual(sample.observacion, 'PACIENTE ESTABLE');
  console.log('✓ 1. Reglas de request.js verificadas (MAYÚSCULAS y exclusiones intactas)');
}

async function login(usuario, password) {
  const res = await reqHttp('POST', '/api/users/login', null, { usuario, password });
  assert(res.status === 200 && res.body.token, `Login falló para ${usuario}: ${JSON.stringify(res)}`);
  return res.body;
}

async function run() {
  verifyRequestInterceptorRules();

  const authRef = await login('referencia@yopmail.com', '123');
  const authRed = await login('redenlace@yopmail.com', '123456');
  const authInfo = await login('informacionsalud@yopmail.com', '123456');
  const authAdmin = await login('admin@gmail.com', '123');
  assert.strictEqual(Number(authRef.user.rol_id), 6);
  assert.strictEqual(Number(authRed.user.rol_id), 2);
  assert.strictEqual(Number(authInfo.user.rol_id), 3);
  assert.strictEqual(Number(authAdmin.user.rol_id), 1);
  console.log('✓ 2. Login real en API para los 4 roles (6, 2, 3, 1) OK');

  const uniqueDoc = String(Math.floor(70000000 + Math.random() * 19000000));
  let pacId = null;
  let solId = null;
  let examPdfId = null;
  let examImgId = null;
  let epiId = null;

  try {
    // 3. Centro de Referencia: crear borrador inicial -> subir PDF & PNG con registro_solicitud_id=NULL -> enviar completa
    const borrador = await reqHttp('POST', '/api/referencias/precarga', authRef.token, {
      estado_referencia: 'Borrador',
      centro_salud_id: authRef.user.centro_salud_id || 6,
      fecha_referencia: '2026-11-29',
      prioridad_solicitada: 'RUTINARIA',
      paciente_tipo_documento: 'CÉDULA',
      paciente_doc_prefijo: 'V',
      paciente_num_documento: uniqueDoc,
      paciente_primer_nombre: 'LUCÍA',
      paciente_segundo_nombre: 'SOFÍA',
      paciente_primer_apellido: 'FERNÁNDEZ',
      paciente_segundo_apellido: 'CASTRO',
      paciente_fecha_nacimiento: '2023-02-14',
      paciente_sexo_registrado: 'FEMENINO',
      paciente_nacionalidades: ['VENEZUELA'],
      pais_nacimiento: 'VENEZUELA',
      representante_primer_nombre: 'MARTA',
      representante_segundo_nombre: 'ELENA',
      representante_primer_apellido: 'CASTRO',
      representante_segundo_apellido: 'RUIZ',
      representante_nacionalidad: 'VENEZUELA',
      representante_parentesco: 'OTRO',
      representante_parentesco_otro: 'ABUELA MATERNA',
      representante_doc_prefijo: 'V',
      representante_doc_numero: '15443322',
      representante_movil: '04141112233',
      representante_telefono: '04124445566',
      representante_telefono_adicional: '02541234567',
      representante_email: 'abuela@yopmail.com',
      medico_nombre_completo: 'CENTRO REGIONAL YARACUY',
      medico_documento: '212321',
      medico_especialidad: 'OTRA',
      medico_especialidad_otra: 'CARDIOLOGÍA PEDIÁTRICA AVANZADA'
    });
    assert(borrador.status === 201 && borrador.body.data?.paciente_id, 'Borrador rol 6 falló: ' + JSON.stringify(borrador));
    pacId = borrador.body.data.paciente_id;
    solId = borrador.body.data.registro_solicitud_id;

    // Buscar paciente por doc como rol 6 y validar que HCIL viene oculto
    const busca = await reqHttp('GET', `/api/referencias/buscar-paciente?tipo_documento=C%C3%A9dula&numero_documento=${uniqueDoc}`, authRef.token);
    assert(busca.status === 200 && busca.body.encontrado === true, 'Búsqueda rol 6 falló');
    assert(!busca.body.data.numero_historia_clinica, 'HCIL debe estar oculto para rol 6 en buscar-paciente');

    // Subir PDF y PNG antes de asociar (con registro_solicitud_id = NULL)
    const upPdf = await reqMultipart(
      '/api/examenes-realizados/upload',
      authRef.token,
      'archivo',
      'rx_torax.pdf',
      'application/pdf',
      Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'),
      { paciente_id: pacId, tipo_evaluacion: 'RADIOGRAFÍA DE TÓRAX' }
    );
    assert(upPdf.status === 201 && upPdf.body.data?.id, 'Upload PDF falló: ' + JSON.stringify(upPdf));
    examPdfId = upPdf.body.data.id;
    assert.strictEqual(upPdf.body.data.registro_solicitud_id, null);

    const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
    const upImg = await reqMultipart(
      '/api/examenes-realizados/upload',
      authRef.token,
      'archivo',
      'ecg.png',
      'image/png',
      png1x1,
      { paciente_id: pacId, tipo_evaluacion: 'ELECTROCARDIOGRAMA (ECG)' }
    );
    assert(upImg.status === 201 && upImg.body.data?.id, 'Upload PNG falló: ' + JSON.stringify(upImg));
    examImgId = upImg.body.data.id;

    // Verificar archivos físicos en uploads/evaluaciones_realizados
    const rxFile = path.resolve(__dirname, '..', upPdf.body.data.ruta_archivo.replace(/^\//, ''));
    const ecgFile = path.resolve(__dirname, '..', upImg.body.data.ruta_archivo.replace(/^\//, ''));
    assert(fs.existsSync(rxFile) && fs.existsSync(ecgFile), 'Archivos físicos deben existir en uploads/evaluaciones_realizados');

    // Eliminar imagen para probar DELETE y verificar borrado físico + BD
    const delImg = await reqHttp('DELETE', `/api/examenes-realizados/${examImgId}`, authRef.token);
    assert(delImg.status === 200, 'Delete imagen falló');
    assert(!fs.existsSync(ecgFile), 'Imagen eliminada físicamente');
    examImgId = null;

    // Enviar solicitud completa vinculando examen_archivo_id
    const envio = await reqHttp('PUT', `/api/referencias/precarga/${solId}`, authRef.token, {
      estado_referencia: 'Enviada',
      centro_salud_id: authRef.user.centro_salud_id || 6,
      fecha_referencia: '2026-11-29',
      prioridad_solicitada: 'PREFERENTE',
      paciente_tipo_documento: 'CÉDULA',
      paciente_doc_prefijo: 'V',
      paciente_num_documento: uniqueDoc,
      paciente_primer_nombre: 'LUCÍA',
      paciente_segundo_nombre: 'SOFÍA',
      paciente_primer_apellido: 'FERNÁNDEZ',
      paciente_segundo_apellido: 'CASTRO',
      paciente_fecha_nacimiento: '2023-02-14',
      paciente_sexo_registrado: 'FEMENINO',
      paciente_nacionalidades: ['VENEZUELA'],
      pais_nacimiento: 'VENEZUELA',
      representante_primer_nombre: 'MARTA',
      representante_segundo_nombre: 'ELENA',
      representante_primer_apellido: 'CASTRO',
      representante_segundo_apellido: 'RUIZ',
      representante_nacionalidad: 'VENEZUELA',
      representante_parentesco: 'OTRO',
      representante_parentesco_otro: 'ABUELA MATERNA',
      representante_doc_prefijo: 'V',
      representante_doc_numero: '15443322',
      representante_movil: '04141112233',
      representante_telefono: '04124445566',
      representante_telefono_adicional: '02541234567',
      representante_email: 'abuela@yopmail.com',
      dx_cardiologico_texto: 'COMUNICACIÓN INTERVENTRICULAR',
      motivo_referencia: 'SOPLO CARDÍACO EN CONTROL',
      cirugia_paliativa_estado: 'NO',
      medico_nombre_completo: 'CENTRO REGIONAL YARACUY',
      medico_documento: '212321',
      medico_especialidad: 'OTRA',
      medico_especialidad_otra: 'CARDIOLOGÍA PEDIÁTRICA AVANZADA',
      laboratorios: [{ prueba: 'HEMOGLOBINA (HB)', resultado: '11.8', unidad: 'G/DL', fecha: '2026-11-28' }],
      evaluaciones: [{ tipo: 'RADIOGRAFÍA DE TÓRAX', estado: 'SÍ', fecha: '2026-11-28', resumen: 'CARDIOMEGALIA LEVE', examen_archivo_id: examPdfId }]
    });
    assert(envio.status === 200 && envio.body.data.estado_referencia === 'Enviada', 'Envío completo rol 6 falló: ' + JSON.stringify(envio));

    const [exLinked] = await db.query('SELECT registro_solicitud_id FROM examenes_realizados WHERE id = ?', [examPdfId]);
    assert.strictEqual(Number(exLinked[0].registro_solicitud_id), Number(solId), 'examenes_realizados no se vinculó automáticamente a registro_solicitud_id');
    console.log('✓ 3. Flujo completo Centro de Referencia (archivo pre-guardado + envío + vinculación + HCIL oculto) OK');

    // 4. Red de Enlace (rol 2): listar con fecha_inicio/fecha_fin, actualizar paciente/rep/clínica/cita
    const cat = await reqHttp('GET', '/api/referencias/catalogos', authRed.token);
    const tcId = cat.body.catalogos?.tipo_cita?.[0]?.id;
    const tpId = cat.body.catalogos?.tipo_procedimiento?.[0]?.id;
    const dg = cat.body.catalogos?.diagnostico_motivo_cita?.[0];

    const updRed = await reqHttp('PUT', `/api/referencias/precarga/${solId}`, authRed.token, {
      paciente_primer_nombre: 'LUCÍA',
      paciente_segundo_nombre: 'VALENTINA',
      paciente_primer_apellido: 'FERNÁNDEZ',
      paciente_segundo_apellido: 'CASTRO',
      paciente_tipo_documento: 'CÉDULA',
      paciente_doc_prefijo: 'V',
      paciente_num_documento: uniqueDoc,
      paciente_fecha_nacimiento: '2023-02-14',
      paciente_sexo_registrado: 'FEMENINO',
      representante_primer_nombre: 'MARTA',
      representante_segundo_nombre: 'ELENA',
      representante_primer_apellido: 'CASTRO',
      representante_segundo_apellido: 'PEREIRA',
      representante_parentesco: 'OTRO',
      representante_parentesco_otro: 'ABUELA MATERNA',
      representante_movil: '04141112233',
      dx_cardiologico_texto: 'COMUNICACIÓN INTERVENTRICULAR PERIMEMBRANOSA',
      fecha_cita: '2026-12-15',
      tipo_cita_id: tcId,
      diagnostico_motivo_id: dg?.id,
      diagnostico_motivo: dg?.nombre || 'CIV',
      procedimiento_planificado_id: tpId
    });
    assert(updRed.status === 200 && updRed.body.data.estatus === 'Programada', 'Update rol 2 falló: ' + JSON.stringify(updRed));

    const listRed = await reqHttp('GET', '/api/referencias/precarga?fecha_inicio=2026-12-10&fecha_fin=2026-12-20', authRed.token);
    const foundRed = listRed.body.data.find((x) => Number(x.registro_solicitud_id) === Number(solId));
    assert(foundRed, 'Listado rol 2 por fecha_inicio/fecha_fin debe devolver la cita programada');
    assert.strictEqual(foundRed.numero_historia_clinica, null, 'HCIL debe ser null para rol 2 en listado');
    console.log('✓ 4. Flujo completo Red de Enlace (listado rango fechas + edición + programación cita) OK');

    // 5. Información de Salud (rol 3): listado con fecha_inicio/fecha_fin, edición paciente y EPI 12
    const listPac = await reqHttp('GET', '/api/pacientes?fecha_inicio=2026-12-10&fecha_fin=2026-12-20', authInfo.token);
    assert(listPac.status === 200 && listPac.body.data.some((p) => Number(p.id) === Number(pacId)), 'Listado pacientes rol 3 con fecha_inicio/fecha_fin falló');

    const detPac = await reqHttp('GET', `/api/pacientes/${pacId}`, authInfo.token);
    assert(detPac.status === 200 && detPac.body.data, 'Detalle paciente rol 3 falló');

    const epiPost = await reqHttp('POST', '/api/epi12', authInfo.token, {
      paciente_id: pacId,
      registro_solicitud_id: solId,
      semana_epidemiologica: 48,
      anio_epidemiologico: 2026,
      fecha_atencion: '2026-12-01',
      establecimiento_salud: 'HCIL',
      grupo_etario: '1 - 4 AÑOS',
      diagnostico_codigo: 'Q21.0',
      diagnostico_descripcion: 'COMUNICACIÓN INTERVENTRICULAR',
      tipo_caso: 'CONFIRMADO'
    });
    assert(epiPost.status === 201 && epiPost.body.data?.id, 'POST /api/epi12 falló: ' + JSON.stringify(epiPost));
    epiId = epiPost.body.data.id;

    const epiGet = await reqHttp('GET', '/api/epi12?semana=48&anio=2026', authInfo.token);
    assert(epiGet.status === 200 && epiGet.body.data.some((e) => Number(e.id) === Number(epiId)), 'GET /api/epi12 filtro semana/anio falló');
    console.log('✓ 5. Flujo completo Información de Salud (listado fechas + detalle + EPI 12) OK');
  } finally {
    if (epiId) await db.query('DELETE FROM epi_12_registro WHERE id = ?', [epiId]);
    if (examPdfId) {
      await reqHttp('DELETE', `/api/examenes-realizados/${examPdfId}`, authRef.token).catch(() => {});
      await db.query('DELETE FROM examenes_realizados WHERE id = ?', [examPdfId]);
    }
    if (examImgId) {
      await reqHttp('DELETE', `/api/examenes-realizados/${examImgId}`, authRef.token).catch(() => {});
      await db.query('DELETE FROM examenes_realizados WHERE id = ?', [examImgId]);
    }
    if (solId) {
      await db.query('DELETE FROM referencia_documento WHERE registro_solicitud_id = ?', [solId]);
      await db.query('DELETE FROM laboratorios WHERE registro_solicitud_id = ?', [solId]);
      await db.query('DELETE FROM referencia_evaluacion WHERE registro_solicitud_id = ?', [solId]);
      await db.query('DELETE FROM referencia_cirugia_previa WHERE registro_solicitud_id = ?', [solId]);
      await db.query('DELETE FROM referencia_historial WHERE registro_solicitud_id = ?', [solId]);
      await db.query('DELETE FROM registro_solicitud WHERE id = ?', [solId]);
    }
    if (pacId) {
      await db.query('DELETE FROM paciente_contacto_responsable WHERE paciente_id = ?', [pacId]);
      await db.query('DELETE FROM paciente WHERE id = ?', [pacId]);
    }
    console.log('✓ Limpieza de registros QA completada.');
  }
  console.log('=== AUDITORÍA INTEGRAL API + BD + REQUEST.JS: PASS ===');
  process.exit(0);
}

run().catch((err) => {
  console.error('QA AUDIT FAILED:', err);
  process.exit(1);
});

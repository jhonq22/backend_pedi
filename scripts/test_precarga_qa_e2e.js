const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const db = require('../config/db');

const precargaReferenciaRoutes = require('../routes/precargaReferenciaRoutes');
const pacienteRoutes = require('../routes/pacienteRoutes');
const dptRoutes = require('../routes/dptRoutes');
const userRoutes = require('../routes/userRoutes');

const app = express();
app.use(express.json());
app.use('/api/referencias', precargaReferenciaRoutes);
app.use('/api/pacientes', pacienteRoutes);
app.use('/api/dpt', dptRoutes);
app.use('/api/users', userRoutes);

const SECRET = process.env.JWT_SECRET || 'secret_key_123';
const makeToken = (user) => jwt.sign(user, SECRET, { expiresIn: '1h' });

const reqJson = (port, method, urlPath, token, body = null) =>
  new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: {
          Authorization: `Bearer ${token}`,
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

const reqMultipartPdf = (port, urlPath, token, filename, contentBuffer, extraFields = {}) =>
  new Promise((resolve, reject) => {
    const boundary = '----QABoundary' + Date.now();
    const parts = [];
    for (const [k, v] of Object.entries(extraFields)) {
      if (v === undefined || v === null) continue;
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    }
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="archivo"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n`)
    );
    parts.push(contentBuffer);
    parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
    const bodyBuf = Buffer.concat(parts);

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': bodyBuf.length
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
    req.write(bodyBuf);
    req.end();
  });

const assert = (cond, msg) => {
  if (!cond) throw new Error('ASSERTION FAILED: ' + msg);
};

async function run() {
  const server = app.listen(0);
  const { port } = server.address();
  console.log(`=== QA E2E HTTP TEST FASE 2 (port ${port}) ===`);

  const tokenRol6 = makeToken({ id: 88, usuario: 'referencia@yopmail.com', rol_id: 6, centro_salud_id: '6' });
  const tokenRol6OtroCentro = makeToken({ id: 9999, usuario: 'otro@yopmail.com', rol_id: 6, centro_salud_id: '1' });
  const tokenRol2 = makeToken({ id: 85, usuario: 'redenlace@yopmail.com', rol_id: 2, centro_salud_id: '6' });
  const tokenRol3 = makeToken({ id: 86, usuario: 'informacionsalud@yopmail.com', rol_id: 3, centro_salud_id: null });

  let createdSolId = null;
  let createdPacId = null;
  let createdSinDocSolId = null;
  let createdSinDocPacId = null;
  let otherSolId = null;
  let uploadedDocId = null;

  try {
    // 1. Catálogos Fase 2 (rol 6 y rol 2) + DPT Estados/Municipios dependientes
    const cat6 = await reqJson(port, 'GET', '/api/referencias/catalogos', tokenRol6);
    assert(cat6.status === 200 && cat6.body.catalogos?.tipo_cita?.length > 0 && cat6.body.estados?.length > 0, 'Catalogos rol 6');
    const tipoDocNames = cat6.body.catalogos.tipo_documento_referencia.map(x => x.nombre);
    assert(!tipoDocNames.some(n => n.toLowerCase() === 'no indicado'), 'No debe existir No indicado');
    assert(tipoDocNames.includes('Cédula') && tipoDocNames.includes('No Cédulado') && tipoDocNames.includes('Pasaporte') && !tipoDocNames.includes('Sin documento'), 'Catálogo tipo_documento 07.12.2026 OK: ' + JSON.stringify(tipoDocNames));
    const sexoNames = cat6.body.catalogos.sexo_referencia.map(x => x.nombre);
    assert(sexoNames.length === 2 && sexoNames.includes('Femenino') && sexoNames.includes('Masculino'), 'Solo Femenino/Masculino: ' + JSON.stringify(sexoNames));
    const parentescoNames = cat6.body.catalogos.parentesco_referencia.map(x => x.nombre);
    assert(!parentescoNames.includes('Otro familiar') && parentescoNames.includes('Otro'), 'Sin Otro familiar en parentesco: ' + JSON.stringify(parentescoNames));
    const estadoClinicoNames = cat6.body.catalogos.estado_clinico_referido.map(x => x.nombre);
    assert(!estadoClinicoNames.includes('Sin documentar'), 'Sin documentar eliminado de estado_clinico_referido');

    const cat2 = await reqJson(port, 'GET', '/api/referencias/catalogos', tokenRol2);
    assert(cat2.status === 200 && cat2.body.catalogos?.tipo_procedimiento?.length > 0, 'Catalogos rol 2');
    const cat3 = await reqJson(port, 'GET', '/api/referencias/catalogos', tokenRol3);
    assert(cat3.status === 403, 'Rol 3 bloqueado en /api/referencias');

    const estDpt = await reqJson(port, 'GET', '/api/dpt/estados', tokenRol6);
    assert(estDpt.status === 200 && estDpt.body.data?.length >= 24, 'DPT estados OK');
    const munById = await reqJson(port, 'GET', `/api/dpt/municipios/${estDpt.body.data[0].id_estado}`, tokenRol6);
    assert(munById.status === 200 && munById.body.data?.length > 0, 'DPT municipios por id_estado OK');
    const munByName = await reqJson(port, 'GET', '/api/dpt/municipios?estado=Yaracuy', tokenRol6);
    assert(munByName.status === 200 && munByName.body.data?.some(m => m.municipio === 'San Felipe'), 'DPT municipios por nombre OK');
    const meRes = await reqJson(port, 'GET', '/api/users/me', tokenRol6);
    assert(meRes.status === 200 && meRes.body.data?.id === 88, 'Endpoint GET /api/users/me OK');
    console.log('✓ 1. Permisos, catálogos Fase 2, GET /api/users/me y DPT Estados/Municipios OK');

    // 2. Búsqueda de paciente (sin HCIL para rol 6)
    const b1 = await reqJson(port, 'GET', '/api/referencias/buscar-paciente?numero_documento=32132332', tokenRol6);
    assert(b1.status === 200 && b1.body.encontrado === true, 'Buscar paciente existente');
    assert(b1.body.data.numero_historia_clinica === null, 'HCIL oculto en buscar-paciente para rol 6');
    const b2 = await reqJson(port, 'GET', '/api/referencias/buscar-paciente?numero_documento=00009998', tokenRol6);
    assert(b2.status === 200 && b2.body.encontrado === false, 'Buscar paciente inexistente');
    console.log('✓ 2. Búsqueda de paciente existente e inexistente (HCIL oculto rol 6) OK');

    // 3. Casos borde de validación (rol 6)
    const badNoName = await reqJson(port, 'POST', '/api/referencias/precarga', tokenRol6, {
      centro_salud_id: 6,
      paciente_primer_nombre: '',
      paciente_primer_apellido: ''
    });
    assert(badNoName.status === 400, `Esperado 400 sin nombres, recibido ${badNoName.status}`);

    const badSat = await reqJson(port, 'POST', '/api/referencias/precarga', tokenRol6, {
      centro_salud_id: 6,
      paciente_primer_nombre: 'Test',
      paciente_primer_apellido: 'Qa',
      saturacion_o2: 150
    });
    assert(badSat.status === 400, `Esperado 400 saturacion > 100, recibido ${badSat.status}`);

    const badFutureBirth = await reqJson(port, 'POST', '/api/referencias/precarga', tokenRol6, {
      centro_salud_id: 6,
      paciente_primer_nombre: 'Test',
      paciente_primer_apellido: 'Futuro',
      paciente_fecha_nacimiento: '2099-01-01'
    });
    assert(badFutureBirth.status === 400, `Esperado 400 fecha nacimiento futura, recibido ${badFutureBirth.status}`);

    const badFutureRef = await reqJson(port, 'POST', '/api/referencias/precarga', tokenRol6, {
      centro_salud_id: 6,
      fecha_referencia: '2099-01-01',
      paciente_primer_nombre: 'Test',
      paciente_primer_apellido: 'RefFuturo'
    });
    assert(badFutureRef.status === 400, `Esperado 400 fecha referencia futura, recibido ${badFutureRef.status}`);

    const badCentro6 = await reqJson(port, 'POST', '/api/referencias/precarga', tokenRol6, {
      centro_salud_id: 1,
      paciente_primer_nombre: 'Test',
      paciente_primer_apellido: 'CentroAjeno'
    });
    assert(badCentro6.status === 403, `Esperado 403 centro distinto para rol 6 asignado, recibido ${badCentro6.status}`);

    const badNombreNums = await reqJson(port, 'POST', '/api/referencias/precarga', tokenRol6, {
      centro_salud_id: 6,
      paciente_primer_nombre: 'Juan 123',
      paciente_primer_apellido: 'Pérez!'
    });
    assert(badNombreNums.status === 400, `Esperado 400 nombres con números/especiales, recibido ${badNombreNums.status}`);

    const badSinMedicoCedula = await reqJson(port, 'POST', '/api/referencias/precarga', tokenRol6, {
      centro_salud_id: 6,
      estado_referencia: 'Enviada',
      paciente_primer_nombre: 'Ana',
      paciente_primer_apellido: 'Pérez',
      medico_nombre_completo: 'Elena Gómez',
      medico_documento: '',
      medico_especialidad: 'Pediatría'
    });
    assert(badSinMedicoCedula.status === 400, `Esperado 400 sin cédula médico remitente, recibido ${badSinMedicoCedula.status}`);

    const badSinMedicoEspOtra = await reqJson(port, 'POST', '/api/referencias/precarga', tokenRol6, {
      centro_salud_id: 6,
      estado_referencia: 'Enviada',
      paciente_primer_nombre: 'Ana',
      paciente_primer_apellido: 'Pérez',
      medico_nombre_completo: 'Elena Gómez',
      medico_documento: '14567890',
      medico_especialidad: 'Otra',
      medico_especialidad_otra: ''
    });
    assert(badSinMedicoEspOtra.status === 400, `Esperado 400 especialidad Otra sin especificar, recibido ${badSinMedicoEspOtra.status}`);

    console.log('✓ 3. Validaciones de entrada Fase 2 (400/403 sin 500) OK');

    // 4. Crear borrador mínimo (rol 6) con 4 nombres separados
    const uniqueDoc = '88776655';
    const draftRes = await reqJson(port, 'POST', '/api/referencias/precarga', tokenRol6, {
      centro_salud_id: 6,
      fecha_referencia: '2026-11-22',
      prioridad_solicitada: 'Rutinaria',
      estado_referencia: 'Borrador',
      paciente_primer_nombre: 'Camila',
      paciente_segundo_nombre: 'Sofía',
      paciente_primer_apellido: 'Mendoza',
      paciente_segundo_apellido: 'Ruiz',
      paciente_tipo_documento: 'Cédula',
      paciente_doc_prefijo: 'V',
      paciente_num_documento: uniqueDoc,
      paciente_fecha_nacimiento: '',
      paciente_sexo_registrado: '',
      cirugia_paliativa_estado: 'No',
      cirugia_paliativa_fecha: '',
      saturacion_o2: '',
      laboratorios: [],
      evaluaciones: []
    });
    assert(draftRes.status === 201 && draftRes.body.data?.registro_solicitud_id, 'Crear borrador mínimo rol 6: ' + JSON.stringify(draftRes.body));
    createdSolId = draftRes.body.data.registro_solicitud_id;
    createdPacId = draftRes.body.data.paciente_id;
    assert(Number(draftRes.body.data.correlativo_centro) > 0, 'Correlativo por centro asignado al crear');

    // 4b. Crear envío completo simulando payload en MAYÚSCULAS desde request.js + "NO CÉDULADO", 3er teléfono, OTRO, OTRA
    const sinDocRes = await reqJson(port, 'POST', '/api/referencias/precarga', tokenRol6, {
      centro_salud_id: 6,
      fecha_referencia: '2026-11-22',
      prioridad_solicitada: 'RUTINARIA',
      estado_referencia: 'ENVIADA',
      paciente_primer_nombre: 'MATEO',
      paciente_segundo_nombre: 'SAMUEL',
      paciente_primer_apellido: 'TORRES',
      paciente_segundo_apellido: 'SILVA',
      paciente_tipo_documento: 'NO CÉDULADO',
      paciente_num_documento: '',
      paciente_fecha_nacimiento: '2025-09-01',
      paciente_sexo_registrado: 'MASCULINO',
      paciente_nacionalidades: ['VENEZUELA'],
      pais_nacimiento: 'VENEZUELA',
      estado_nacimiento: 'YARACUY',
      municipio_nacimiento: 'SAN FELIPE',
      representante_primer_nombre: 'LAURA',
      representante_segundo_nombre: 'ISABEL',
      representante_primer_apellido: 'SILVA',
      representante_segundo_apellido: 'MENDOZA',
      representante_nombres: 'LAURA ISABEL',
      representante_apellidos: 'SILVA MENDOZA',
      representante_nacionalidad: 'VENEZUELA',
      representante_parentesco: 'OTRO',
      representante_parentesco_otro: 'TÍA MATERNA',
      representante_doc_prefijo: 'V',
      representante_doc_numero: '17222333',
      representante_movil: '04141112233',
      representante_telefono: '0254-12345678901234567890',
      representante_telefono_adicional: '04129998877',
      motivo_referencia: 'SOPLO SISTÓLICO EN ESTUDIO',
      cirugia_paliativa_estado: 'SÍ',
      cirugia_paliativa_tipo: 'FÍSTULA SISTÉMICO PULMONAR',
      cirugia_paliativa_fecha: '2026-01-15',
      medico_nombre_completo: 'ELENA GÓMEZ',
      medico_documento: '14567890',
      medico_especialidad: 'OTRA',
      medico_especialidad_otra: 'CARDIOPATÍAS CONGÉNITAS',
      laboratorios: [{ prueba: 'HEMOGLOBINA (HB)', resultado: '11.5', unidad: 'G/DL', fecha: '' }],
      evaluaciones: [{ tipo: 'RADIOGRAFÍA DE TÓRAX', estado: 'SÍ', fecha: '2026-11-20', resumen: 'CARDIOMEGALIA LEVE' }]
    });
    assert(sinDocRes.status === 201 && sinDocRes.body.data?.registro_solicitud_id, 'Crear precarga No Cédulado rol 6: ' + JSON.stringify(sinDocRes.body));
    createdSinDocSolId = sinDocRes.body.data.registro_solicitud_id;
    createdSinDocPacId = sinDocRes.body.data.paciente_id;
    const detSinDoc = await reqJson(port, 'GET', `/api/referencias/precarga/${createdSinDocSolId}`, tokenRol6);
    assert(
      detSinDoc.status === 200 &&
      detSinDoc.body.data?.representante_primer_nombre === 'LAURA' &&
      detSinDoc.body.data?.representante_segundo_nombre === 'ISABEL' &&
      detSinDoc.body.data?.representante_primer_apellido === 'SILVA' &&
      detSinDoc.body.data?.representante_segundo_apellido === 'MENDOZA',
      'Verificar 4 campos separados representante en GET detalle referencia'
    );
    const detPacInfo = await reqJson(port, 'GET', `/api/pacientes/${createdSinDocPacId}`, tokenRol6);
    assert(
      detPacInfo.status === 200 &&
      detPacInfo.body.data?.contacto_primer_nombre === 'LAURA' &&
      detPacInfo.body.data?.contacto_segundo_apellido === 'MENDOZA' &&
      detPacInfo.body.data?.contactos?.[0]?.primer_nombre === 'LAURA' &&
      detPacInfo.body.data?.contactos?.[0]?.segundo_apellido === 'MENDOZA',
      'Verificar 4 campos separados representante en GET paciente + contactos'
    );
    console.log('✓ 4b. Envío "No Cédulado" + campos Fase 2 + 4 campos representante (rol 6) ID:', createdSinDocSolId);

    // 4c. Subir documento PDF adjunto y verificar lectura base64
    const dummyPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
    const upRes = await reqMultipartPdf(port, '/api/referencias/documentos/upload', tokenRol6, 'informe_qa.pdf', dummyPdf, {
      descripcion: 'Informe ecocardiográfico QA',
      registro_solicitud_id: String(createdSolId),
      paciente_id: String(createdPacId)
    });
    assert(upRes.status === 201 && upRes.body.data?.id, 'Upload documento adjunto: ' + JSON.stringify(upRes.body));
    uploadedDocId = upRes.body.data.id;

    const verDocRes = await reqJson(port, 'GET', `/api/referencias/documentos/${uploadedDocId}/ver`, tokenRol6);
    assert(verDocRes.status === 200 && verDocRes.body.data?.base64, 'Ver documento adjunto base64 OK');
    console.log('✓ 4c. Subida y visualización de documento adjunto OK ID:', uploadedDocId);

    // 5. Actualizar a Enviada completa (rol 6) + edición libre de paciente
    const sendRes = await reqJson(port, 'PUT', `/api/referencias/precarga/${createdSolId}`, tokenRol6, {
      paciente_id: createdPacId,
      centro_salud_id: 6,
      fecha_referencia: '2026-11-22',
      prioridad_solicitada: 'Urgente',
      estado_referencia: 'Enviada',
      paciente_primer_nombre: 'Camila',
      paciente_segundo_nombre: 'Sofía',
      paciente_primer_apellido: 'Mendoza',
      paciente_segundo_apellido: 'Ruiz',
      paciente_tipo_documento: 'Cédula',
      paciente_doc_prefijo: 'E',
      paciente_num_documento: uniqueDoc,
      paciente_fecha_nacimiento: '2022-05-10',
      paciente_sexo_registrado: 'Femenino',
      paciente_nacionalidades: ['Venezuela', 'Colombia'],
      pais_nacimiento: 'Venezuela',
      estado_nacimiento: 'Yaracuy',
      municipio_nacimiento: 'San Felipe',
      domicilio_estado: 'Yaracuy',
      domicilio_municipio: 'San Felipe',
      domicilio_direccion: 'Av. Principal',
      representante_primer_nombre: 'Ana',
      representante_segundo_nombre: 'María',
      representante_primer_apellido: 'Ruiz',
      representante_segundo_apellido: 'Gómez',
      representante_nombres: 'Ana María',
      representante_apellidos: 'Ruiz Gómez',
      representante_nacionalidad: 'Colombia',
      representante_parentesco: 'Madre',
      representante_doc_prefijo: 'V',
      representante_doc_numero: '19111222',
      representante_movil: '04141234567',
      representante_telefono_adicional: '04261112233',
      dx_cardiologico_texto: 'CIA ostium secundum',
      dx_cardiologico_certeza: 'Confirmado',
      estado_clinico_actual: 'Estable',
      motivo_referencia: 'Evaluación quirúrgica',
      saturacion_o2: 95,
      cirugia_paliativa_estado: 'No',
      medico_nombre_completo: 'Carlos Pérez',
      medico_documento: '12345678',
      medico_especialidad: 'Pediatría',
      laboratorios: [
        { prueba: 'Hemoglobina (Hb)', resultado: '12.1', unidad: 'g/dL', fecha: '2026-11-22' }
      ],
      evaluaciones: [
        { tipo: 'Ecocardiograma Doppler', estado: 'Sí', fecha: '2026-11-22', resumen: 'CIA 8mm' }
      ],
      documento_ids: [uploadedDocId]
    });
    assert(sendRes.status === 200 && sendRes.body.data.estado_referencia === 'Enviada', 'Enviar referencia rol 6');

    const getRol6 = await reqJson(port, 'GET', `/api/referencias/precarga/${createdSolId}`, tokenRol6);
    assert(getRol6.status === 200, 'Leer referencia rol 6');
    const r6d = getRol6.body.data;
    assert(r6d.numero_historia_clinica === null, 'HCIL debe ser null para rol 6');
    assert(r6d.paciente_doc_prefijo === 'E', 'Prefijo E editado y persistido para rol 6');
    assert(Array.isArray(r6d.paciente_nacionalidades) && r6d.paciente_nacionalidades.length === 2, 'Nacionalidades múltiples persistidas');
    assert(r6d.representante_telefono_adicional === '04261112233', '3er teléfono persistido');
    assert(Array.isArray(r6d.documentos) && r6d.documentos.some(x => x.id === uploadedDocId), 'Documento vinculado en GET detalle');

    // Verificar en BD prefijo_documento, contacto_prefijo_documento y HCIL sin prefijo V
    const [pacCheck] = await db.query(
      'SELECT prefijo_documento, contacto_prefijo_documento FROM paciente WHERE id = ?',
      [createdPacId]
    );
    assert(pacCheck[0]?.prefijo_documento === 'E' && pacCheck[0]?.contacto_prefijo_documento === 'V', 'Columnas prefijo_documento y contacto_prefijo_documento persistidas en BD');
    const [sinDocPacCheck] = await db.query(
      'SELECT numero_historia_clinica FROM paciente WHERE id = ?',
      [createdSinDocPacId]
    );
    assert(!String(sinDocPacCheck[0]?.numero_historia_clinica || '').startsWith('V'), `HCIL no debe iniciar con V, recibido: ${sinDocPacCheck[0]?.numero_historia_clinica}`);

    // Control de acceso: otro usuario rol 6 de otro centro no puede editar
    const forbidden6 = await reqJson(port, 'PUT', `/api/referencias/precarga/${createdSolId}`, tokenRol6OtroCentro, {
      paciente_nombres: 'Hack',
      paciente_apellidos: 'Test'
    });
    assert(forbidden6.status === 403, `Esperado 403 otro centro rol 6, recibido ${forbidden6.status}`);
    console.log('✓ 5. Envío completo (rol 6) y bloqueo 403 entre centros OK');

    // 6. Bloqueos de creación para rol 2 (Red de Enlace)
    const blockPrecarga2 = await reqJson(port, 'POST', '/api/referencias/precarga', tokenRol2, {
      paciente_nombres: 'No',
      paciente_apellidos: 'Debe'
    });
    assert(blockPrecarga2.status === 403, `Esperado 403 POST precarga rol 2, recibido ${blockPrecarga2.status}`);
    const blockPac2 = await reqJson(port, 'POST', '/api/pacientes', tokenRol2, { primer_nombre: 'No' });
    assert(blockPac2.status === 403, `Esperado 403 POST paciente rol 2, recibido ${blockPac2.status}`);
    console.log('✓ 6. Bloqueo de creación paciente/precarga para rol 2 (403) OK');

    // 7. Listado filtrado por centro para rol 2 (excluye otros centros)
    const [insOther] = await db.query(
      `INSERT INTO registro_solicitud (paciente_id, centro_salud_id, centro_origen_nombre, fecha_referencia, estado_referencia, estatus)
       VALUES (?, 1, 'Hospital Vargas de Caracas', '2026-11-22', 'Enviada', 'Pendiente')`,
      [createdPacId]
    );
    otherSolId = insOther.insertId;

    const hist2 = await reqJson(port, 'GET', '/api/referencias/precarga', tokenRol2);
    assert(hist2.status === 200, 'Listar histórico rol 2');
    const ids2 = hist2.body.data.map((r) => r.registro_solicitud_id);
    assert(ids2.includes(createdSolId), 'Rol 2 ve solicitud de su centro (6)');
    assert(!ids2.includes(otherSolId), 'Rol 2 NO ve solicitud de otro centro (1)');
    const forbidden2Get = await reqJson(port, 'GET', `/api/referencias/precarga/${otherSolId}`, tokenRol2);
    assert(forbidden2Get.status === 403, 'Rol 2 recibe 403 al intentar leer otro centro');
    console.log('✓ 7. Filtro estricto por centro_salud_id para rol 2 OK');

    // 8. Edición por rol 2: actualiza paciente/representante + 4 campos cita, NO modifica clínicos/labs/evals
    const tipoCitaId = cat2.body.catalogos.tipo_cita[0].id;
    const procId = cat2.body.catalogos.tipo_procedimiento[0].id;
    const diagId = cat2.body.catalogos.diagnostico_motivo_cita[0].id;
    const diagNombre = cat2.body.catalogos.diagnostico_motivo_cita[0].nombre;

    const upd2 = await reqJson(port, 'PUT', `/api/referencias/precarga/${createdSolId}`, tokenRol2, {
      paciente_id: createdPacId,
      paciente_nombres: 'Camila Valeria',
      paciente_apellidos: 'Mendoza López',
      paciente_tipo_documento: 'Cédula',
      paciente_doc_prefijo: 'V',
      paciente_num_documento: uniqueDoc,
      paciente_fecha_nacimiento: '2022-05-11',
      paciente_sexo_registrado: 'Femenino',
      domicilio_estado: 'Yaracuy',
      domicilio_municipio: '',
      representante_nombres: 'Ana María',
      representante_apellidos: 'Ruiz Pérez',
      representante_parentesco: 'Madre',
      representante_movil: '04149998877',
      dx_cardiologico_texto: 'CIA ostium secundum ampliada',
      dx_cardiologico_certeza: 'Confirmado',
      estado_clinico_actual: 'Estable',
      motivo_referencia: 'Evaluación quirúrgica programada por Red de Enlace',
      saturacion_o2: 96,
      laboratorios: [],
      evaluaciones: [],
      fecha_cita: '2026-12-05',
      tipo_cita_id: tipoCitaId,
      procedimiento_planificado_id: procId,
      diagnostico_motivo_id: diagId,
      diagnostico_motivo: diagNombre
    });
    assert(upd2.status === 200 && upd2.body.data.estatus === 'Programada', 'PUT rol 2 OK: ' + JSON.stringify(upd2.body));

    const verif = await reqJson(port, 'GET', `/api/referencias/precarga/${createdSolId}`, tokenRol2);
    const d = verif.body.data;
    assert(d.paciente_nombres === 'Camila Valeria', 'Nombre actualizado por rol 2');
    assert(d.domicilio_municipio === '', 'Municipio limpiado por rol 2');
    assert(d.representante_nombres === 'Ana María', 'Representante actualizado por rol 2');
    assert(d.fecha_cita === '2026-12-05', 'fecha_cita actualizada');
    assert(Number(d.tipo_cita_id) === Number(tipoCitaId), 'tipo_cita_id actualizado');
    assert(Number(d.procedimiento_planificado_id) === Number(procId), 'procedimiento_planificado_id actualizado');
    assert(Number(d.diagnostico_motivo_id) === Number(diagId), 'diagnostico_motivo_id actualizado');
    assert(d.dx_cardiologico_texto === 'CIA ostium secundum ampliada', 'Diagnóstico cardiológico actualizado por rol 2');
    assert(d.dx_cardiologico_certeza === 'Confirmado', 'Certeza diagnóstica actualizada por rol 2');
    assert(d.estado_clinico_actual === 'Estable', 'Estado clínico actualizado por rol 2');
    assert(d.motivo_referencia === 'Evaluación quirúrgica programada por Red de Enlace', 'Motivo de referencia actualizado por rol 2');
    assert(Number(d.saturacion_o2) === 96, 'Saturación O2 actualizada por rol 2');
    assert(d.laboratorios.length === 1, 'Laboratorios protegidos intactos');
    assert(d.evaluaciones.length === 1, 'Evaluaciones protegidas intactas');

    // Filtro por Fecha de consulta y rango fecha_inicio/fecha_fin (rol 2)
    const filtroFecha = await reqJson(port, 'GET', '/api/referencias/precarga?fecha_consulta=2026-12-05', tokenRol2);
    assert(filtroFecha.status === 200 && filtroFecha.body.data.some(r => r.registro_solicitud_id === createdSolId && r.fecha_cita === '2026-12-05'), 'Filtro fecha_consulta exacto rol 2 OK');
    const filtroRango = await reqJson(port, 'GET', '/api/referencias/precarga?fecha_inicio=2026-12-01&fecha_fin=2026-12-10', tokenRol2);
    assert(filtroRango.status === 200 && filtroRango.body.data.some(r => r.registro_solicitud_id === createdSolId), 'Filtro rango fecha_inicio/fecha_fin rol 2 OK');
    const filtroRangoFuera = await reqJson(port, 'GET', '/api/referencias/precarga?fecha_inicio=2027-01-01&fecha_fin=2027-01-31', tokenRol2);
    assert(filtroRangoFuera.status === 200 && !filtroRangoFuera.body.data.some(r => r.registro_solicitud_id === createdSolId), 'Filtro rango fuera de fecha excluye registro rol 2 OK');

    // 8b. Rol 2: validar rechazo limpio 400 de FK inválida y documento duplicado
    const badTipoCita2 = await reqJson(port, 'PUT', `/api/referencias/precarga/${createdSolId}`, tokenRol2, {
      paciente_nombres: 'Camila Valeria',
      paciente_apellidos: 'Mendoza López',
      tipo_cita_id: 9999999
    });
    assert(badTipoCita2.status === 400, `Esperado 400 tipo_cita_id inválido, recibido ${badTipoCita2.status}`);

    const dupDoc2 = await reqJson(port, 'PUT', `/api/referencias/precarga/${createdSinDocSolId}`, tokenRol2, {
      paciente_id: createdPacId, // Intento de manipular paciente_id debe ignorarse
      paciente_nombres: 'Mateo Samuel',
      paciente_apellidos: 'Torres Silva',
      paciente_tipo_documento: 'Cédula',
      paciente_doc_prefijo: 'V',
      paciente_num_documento: uniqueDoc
    });
    assert(dupDoc2.status === 400, `Esperado 400 documento duplicado en rol 2, recibido ${dupDoc2.status}`);
    console.log('✓ 8. Actualización rol 2 (paciente, representante, cita, guardias FK/duplicados) OK');
  } finally {
    if (uploadedDocId) {
      await reqJson(port, 'DELETE', `/api/referencias/documentos/${uploadedDocId}`, tokenRol6).catch(() => {});
      await db.query('DELETE FROM referencia_documento WHERE id = ?', [uploadedDocId]);
    }
    for (const sid of [createdSolId, createdSinDocSolId, otherSolId].filter(Boolean)) {
      await db.query('DELETE FROM referencia_documento WHERE registro_solicitud_id = ?', [sid]);
      await db.query('DELETE FROM laboratorios WHERE registro_solicitud_id = ?', [sid]);
      await db.query('DELETE FROM referencia_evaluacion WHERE registro_solicitud_id = ?', [sid]);
      await db.query('DELETE FROM referencia_cirugia_previa WHERE registro_solicitud_id = ?', [sid]);
      await db.query('DELETE FROM referencia_historial WHERE registro_solicitud_id = ?', [sid]);
      await db.query('DELETE FROM registro_solicitud WHERE id = ?', [sid]);
    }
    for (const pid of [createdPacId, createdSinDocPacId].filter(Boolean)) {
      await db.query('DELETE FROM paciente_contacto_responsable WHERE paciente_id = ?', [pid]);
      await db.query('DELETE FROM paciente WHERE id = ?', [pid]);
    }
    server.close();
    console.log('✓ Limpieza de registros QA completada.');
  }

  console.log('=== TODOS LOS TESTS QA E2E (ROL 2 Y ROL 6) PASARON ===');
  process.exit(0);
}

run().catch((err) => {
  console.error('QA E2E FAILED:', err);
  process.exit(1);
});

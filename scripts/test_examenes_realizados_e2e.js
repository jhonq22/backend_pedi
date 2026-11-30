const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const express = require('express');
const http = require('http');
const assert = require('assert');
const jwt = require('jsonwebtoken');
const db = require('../config/db');

const examenesRealizadosRoutes = require('../routes/examenesRealizadosRoutes');
const precargaReferenciaRoutes = require('../routes/precargaReferenciaRoutes');
const { UPLOADS_ROOT, EVALUACIONES_DIR, ensureUploadDirs } = require('../controllers/examenesRealizadosController');

const app = express();
app.use(express.json());
ensureUploadDirs();
app.use('/uploads', express.static(UPLOADS_ROOT));
app.use('/api/examenes-realizados', examenesRealizadosRoutes);
app.use('/api/referencias', precargaReferenciaRoutes);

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
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          try {
            resolve({ status: res.statusCode, body: JSON.parse(raw), rawBuffer: Buffer.concat(chunks) });
          } catch {
            resolve({ status: res.statusCode, body: raw, rawBuffer: Buffer.concat(chunks) });
          }
        });
      }
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });

const reqMultipart = (port, urlPath, token, fieldName, fileName, mimeType, fileBuffer, fields = {}) =>
  new Promise((resolve, reject) => {
    const boundary = `----FormBoundary${Date.now()}`;
    const parts = [];
    for (const [k, v] of Object.entries(fields)) {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    }
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${fileName}"\r\nContent-Type: ${mimeType}\r\n\r\n`));
    parts.push(fileBuffer);
    parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
    const payload = Buffer.concat(parts);

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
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

async function run() {
  const server = app.listen(0);
  const { port } = server.address();
  let uploadedId = null;
  let uploadedFilename = null;
  let createdSolId = null;
  let createdPacId = null;

  try {
    const tokenRol6 = makeToken({ id: 9996, usuario: 'centro_ref_qa', rol_id: 6, centro_salud_id: '6', dep_id: 1 });

    // 1. Validar que rechace formato inválido (.txt)
    const badMime = await reqMultipart(
      port,
      '/api/examenes-realizados/upload',
      tokenRol6,
      'archivo',
      'notas.txt',
      'text/plain',
      Buffer.from('texto plano'),
      { paciente_id: '1', tipo_evaluacion: 'Radiografía de tórax' }
    );
    assert.strictEqual(badMime.status, 400, 'Debe rechazar archivos distintos a PDF o imagen');

    // 2. Crear paciente borrador vía precarga para obtener paciente_id limpio (luego se prueba subida antes de asociar nueva solicitud o con solicitud_id null)
    const uniqueDoc = String(Math.floor(70000000 + Math.random() * 19000000));
    const draftRes = await reqJson(port, 'POST', '/api/referencias/precarga', tokenRol6, {
      centro_salud_id: 6,
      fecha_referencia: '2026-11-29',
      estado_referencia: 'Borrador',
      paciente_primer_nombre: 'Mateo',
      paciente_primer_apellido: 'Rojas',
      paciente_tipo_documento: 'Cédula',
      paciente_doc_prefijo: 'V',
      paciente_num_documento: uniqueDoc,
      laboratorios: [],
      evaluaciones: []
    });
    assert.strictEqual(draftRes.status, 201, 'Debe crear paciente borrador de prueba');
    createdPacId = draftRes.body.data.paciente_id;
    const firstSolId = draftRes.body.data.registro_solicitud_id;

    // 3. Rechazar subida sin paciente_id
    const missingPac = await reqMultipart(
      port,
      '/api/examenes-realizados/upload',
      tokenRol6,
      'archivo',
      'rx_sin_pac.pdf',
      'application/pdf',
      Buffer.from('%PDF-1.4\n%%EOF'),
      { tipo_evaluacion: 'Radiografía de tórax' }
    );
    assert.strictEqual(missingPac.status, 400, 'Debe rechazar subida sin paciente_id');

    // 4. Subir PDF válido con registro_solicitud_id = null (antes de asociar solicitud)
    const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
    const upRes = await reqMultipart(
      port,
      '/api/examenes-realizados/upload',
      tokenRol6,
      'archivo',
      'rx_torax_qa.pdf',
      'application/pdf',
      pdfBytes,
      {
        paciente_id: String(createdPacId),
        tipo_evaluacion: 'Radiografía de tórax'
      }
    );
    assert.strictEqual(upRes.status, 201, `Upload válido debe devolver 201, recibió ${upRes.status}: ${JSON.stringify(upRes.body)}`);
    uploadedId = upRes.body.data.id;
    uploadedFilename = upRes.body.data.nombre_archivo;
    const ruta = upRes.body.data.ruta_archivo;
    assert.ok(ruta.startsWith('/uploads/evaluaciones_realizados/'), 'La ruta debe estar en /uploads/evaluaciones_realizados/');
    const diskPath = path.join(EVALUACIONES_DIR, uploadedFilename);
    assert.ok(fs.existsSync(diskPath), 'El archivo físico debe existir en uploads/evaluaciones_realizados/');

    // 5. Verificar estático /uploads para previsualización
    const staticRes = await reqJson(port, 'GET', ruta, tokenRol6);
    assert.strictEqual(staticRes.status, 200, 'Express static /uploads debe servir el PDF con 200');
    assert.strictEqual(staticRes.rawBuffer.toString('utf8'), pdfBytes.toString('utf8'));

    // 6. Listar por paciente (incluyendo pendientes NULL)
    const listRes = await reqJson(port, 'GET', `/api/examenes-realizados/paciente/${createdPacId}?registro_solicitud_id=999999`, tokenRol6);
    assert.strictEqual(listRes.status, 200);
    assert.ok(listRes.body.data.some((x) => Number(x.id) === Number(uploadedId)), 'Debe listar archivo pendiente con registro_solicitud_id NULL');

    // 7. Guardar solicitud asociando exámenes pendientes
    const solRes = await reqJson(port, 'PUT', `/api/referencias/precarga/${firstSolId}`, tokenRol6, {
      paciente_id: createdPacId,
      centro_salud_id: 6,
      fecha_referencia: '2026-11-29',
      estado_referencia: 'Borrador',
      paciente_primer_nombre: 'Mateo',
      paciente_primer_apellido: 'Rojas',
      paciente_tipo_documento: 'Cédula',
      paciente_doc_prefijo: 'V',
      paciente_num_documento: uniqueDoc,
      evaluaciones: [
        { tipo: 'Radiografía de tórax', estado: 'Sí', fecha: '2026-11-29', resumen: 'Cardiomegalia grado II' }
      ]
    });
    assert.strictEqual(solRes.status, 200);
    createdSolId = solRes.body.data.registro_solicitud_id;

    // Verificar en detalle referencia + BD que se asoció registro_solicitud_id y referencia_evaluacion_id
    const detRes = await reqJson(port, 'GET', `/api/referencias/precarga/${createdSolId}`, tokenRol6);
    assert.strictEqual(detRes.status, 200);
    const attached = (detRes.body.data?.examenes_archivos || []).find((x) => Number(x.id) === Number(uploadedId));
    assert.ok(attached, 'Detalle de referencia debe incluir examenes_archivos');
    assert.strictEqual(Number(attached.registro_solicitud_id), Number(createdSolId), 'registro_solicitud_id debe quedar asociado');
    assert.ok(Number(attached.referencia_evaluacion_id) > 0, 'referencia_evaluacion_id debe quedar vinculado');

    // 8. Eliminar archivo y verificar borrado físico + lógico
    const delRes = await reqJson(port, 'DELETE', `/api/examenes-realizados/${uploadedId}`, tokenRol6);
    assert.strictEqual(delRes.status, 200);
    assert.ok(!fs.existsSync(diskPath), 'El archivo físico debe eliminarse del disco');

    const [dbCheck] = await db.query('SELECT estatus FROM examenes_realizados WHERE id = ?', [uploadedId]);
    assert.strictEqual(dbCheck[0].estatus, 0, 'El registro debe quedar en estatus = 0');

    console.log('QA Evaluaciones realizadas (upload, static preview, vinculación solicitud, delete): PASS');
  } finally {
    if (uploadedId) await db.query('DELETE FROM examenes_realizados WHERE id = ?', [uploadedId]).catch(() => {});
    if (createdSolId) {
      await db.query('DELETE FROM referencia_evaluacion WHERE registro_solicitud_id = ?', [createdSolId]).catch(() => {});
      await db.query('DELETE FROM referencia_historial WHERE registro_solicitud_id = ?', [createdSolId]).catch(() => {});
      await db.query('DELETE FROM registro_solicitud WHERE id = ?', [createdSolId]).catch(() => {});
    }
    if (createdPacId) {
      await db.query('DELETE FROM paciente_contacto_responsable WHERE paciente_id = ?', [createdPacId]).catch(() => {});
      await db.query('DELETE FROM paciente WHERE id = ?', [createdPacId]).catch(() => {});
    }
    server.close();
    await db.end();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Fallo QA Evaluaciones realizadas:', err);
    process.exit(1);
  });

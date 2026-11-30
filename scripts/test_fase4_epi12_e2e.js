const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const express = require('express');
const http = require('http');
const assert = require('assert');
const jwt = require('jsonwebtoken');
const db = require('../config/db');

const pacienteRoutes = require('../routes/pacienteRoutes');
const epi12Routes = require('../routes/epi12Routes');

const app = express();
app.use(express.json());
app.use('/api/pacientes', pacienteRoutes);
app.use('/api/epi12', epi12Routes);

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

async function run() {
  const server = app.listen(0);
  const { port } = server.address();
  let createdEpiId = null;

  try {
    const tokenRol3 = makeToken({ id: 9993, usuario: 'info_salud_qa', rol_id: 3, dep_id: 1 });
    const tokenRol2 = makeToken({ id: 9992, usuario: 'red_enlace_qa', rol_id: 2, dep_id: 1 });
    const tokenRol6 = makeToken({ id: 9996, usuario: 'centro_ref_qa', rol_id: 6, dep_id: 1 });

    // 1. Verificar GET /api/pacientes y filtro por fecha
    const pacRes = await reqJson(port, 'GET', '/api/pacientes?limit=5', tokenRol3);
    assert.strictEqual(pacRes.status, 200, 'GET /api/pacientes debe responder 200 para rol 3');
    assert.ok(Array.isArray(pacRes.body.data), 'GET /api/pacientes debe devolver un array data');

    const [pacDb] = await db.query('SELECT id FROM paciente WHERE estatus = 1 ORDER BY id DESC LIMIT 1');
    assert.ok(pacDb.length > 0, 'Debe existir al menos un paciente activo para probar EPI 12');
    const pacienteId = pacDb[0].id;

    const hoy = new Date().toISOString().slice(0, 10);
    const pacFechaRes = await reqJson(port, 'GET', `/api/pacientes?fecha=${hoy}`, tokenRol3);
    assert.strictEqual(pacFechaRes.status, 200, 'GET /api/pacientes con filtro fecha debe responder 200');
    assert.ok(typeof pacFechaRes.body.total === 'number', 'total debe ser numérico');

    // 2. Verificar RBAC de EPI 12 (rol 2 y rol 6 bloqueados con 403)
    const r2 = await reqJson(port, 'GET', '/api/epi12', tokenRol2);
    assert.strictEqual(r2.status, 403, 'Rol 2 debe recibir 403 en /api/epi12');

    const r6 = await reqJson(port, 'GET', '/api/epi12', tokenRol6);
    assert.strictEqual(r6.status, 403, 'Rol 6 debe recibir 403 en /api/epi12');

    // 3. Catálogos EPI 12 para rol 3
    const catRes = await reqJson(port, 'GET', '/api/epi12/catalogos', tokenRol3);
    assert.strictEqual(catRes.status, 200, 'GET /api/epi12/catalogos debe responder 200');
    assert.ok(Array.isArray(catRes.body?.data?.centros_salud), 'centros_salud debe ser un array');

    // 4. Crear registro EPI 12 (POST /api/epi12)
    const postRes = await reqJson(port, 'POST', '/api/epi12', tokenRol3, {
      paciente_id: pacienteId,
      fecha_atencion: hoy,
      fecha_notificacion: hoy,
      establecimiento_salud: 'Hospital Cardiologico Infantil',
      diagnostico_codigo: 'q21.0',
      diagnostico_descripcion: 'comunicacion interventricular prueba qa',
      tipo_caso: 'sospechoso',
      condicion_egreso: 'ambulatorio',
      observaciones: 'observacion qa fase 4'
    });
    assert.strictEqual(postRes.status, 201, `POST /api/epi12 debe responder 201, recibió ${postRes.status}: ${JSON.stringify(postRes.body)}`);
    createdEpiId = postRes.body?.data?.id;
    assert.ok(createdEpiId, 'Debe retornar ID de registro creado');
    assert.strictEqual(postRes.body.data.diagnostico_codigo, 'Q21.0', 'Código CIE-10 debe guardarse en MAYÚSCULAS');
    assert.strictEqual(postRes.body.data.diagnostico_descripcion, 'COMUNICACION INTERVENTRICULAR PRUEBA QA', 'Diagnóstico en MAYÚSCULAS');
    assert.strictEqual(postRes.body.data.tipo_caso, 'SOSPECHOSO', 'Tipo caso en MAYÚSCULAS');

    // 5. Filtrar GET /api/epi12 por semana, año y fecha
    const semana = postRes.body.data.semana_epidemiologica;
    const anio = postRes.body.data.anio_epidemiologico;
    const getFiltered = await reqJson(port, 'GET', `/api/epi12?semana=${semana}&anio=${anio}&fecha=${hoy}`, tokenRol3);
    assert.strictEqual(getFiltered.status, 200, 'GET /api/epi12 filtrado debe responder 200');
    assert.ok(getFiltered.body.data.some((x) => Number(x.id) === Number(createdEpiId)), 'Registro creado debe aparecer en filtro semanal y por fecha');

    // 6. Actualizar registro (PUT /api/epi12/:id)
    const putRes = await reqJson(port, 'PUT', `/api/epi12/${createdEpiId}`, tokenRol3, {
      tipo_caso: 'confirmado',
      condicion_egreso: 'hospitalizado',
      diagnostico_descripcion: 'comunicacion interventricular confirmada'
    });
    assert.strictEqual(putRes.status, 200, 'PUT /api/epi12/:id debe responder 200');
    assert.strictEqual(putRes.body.data.tipo_caso, 'CONFIRMADO');
    assert.strictEqual(putRes.body.data.condicion_egreso, 'HOSPITALIZADO');

    // 7. Eliminar registro (DELETE /api/epi12/:id)
    const delRes = await reqJson(port, 'DELETE', `/api/epi12/${createdEpiId}`, tokenRol3);
    assert.strictEqual(delRes.status, 200, 'DELETE /api/epi12/:id debe responder 200');

    console.log('QA Fase 4 (Pacientes filtro fecha + EPI 12 CRUD + RBAC): PASS');
  } finally {
    if (createdEpiId) {
      await db.query('DELETE FROM epi_12_registro WHERE id = ?', [createdEpiId]).catch(() => {});
    }
    server.close();
    await db.end();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Fallo QA Fase 4:', err);
    process.exit(1);
  });

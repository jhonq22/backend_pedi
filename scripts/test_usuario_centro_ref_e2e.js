const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const express = require('express');
const http = require('http');
const assert = require('assert');
const jwt = require('jsonwebtoken');
const db = require('../config/db');

const userRoutes = require('../routes/userRoutes');
const precargaReferenciaRoutes = require('../routes/precargaReferenciaRoutes');

const app = express();
app.use(express.json());
app.use('/api/users', userRoutes);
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

async function run() {
  const server = app.listen(0);
  const { port } = server.address();
  let createdUserId = null;

  try {
    const tokenAdmin = makeToken({ id: 1, usuario: 'admin_qa', rol_id: 1, dep_id: 1 });
    const username = `qa_ref_${Date.now()}@test.org`;

    // 1. Debe rechazar creación de rol 6 sin datos obligatorios de médico remitente
    const failRes = await reqJson(port, 'POST', '/api/users/register', tokenAdmin, {
      usuario: username,
      password: 'Password123',
      nombres: 'CENTRO REGIONAL YARACUY',
      rol_id: 6,
      centro_salud_id: '6'
    });
    assert.strictEqual(failRes.status, 400, 'Debe rechazar rol 6 sin medico_nombre/cedula/especialidad');

    // 2. Crear rol 6 completo
    const okRes = await reqJson(port, 'POST', '/api/users/register', tokenAdmin, {
      usuario: username,
      password: 'Password123',
      nombres: 'CENTRO REGIONAL YARACUY',
      medico_nombre: 'CARLOS PÉREZ',
      cedula: '14567890',
      especialidad: 'PEDIATRÍA',
      registro_mms: 'MMS-7788',
      registro_cm: 'CM-9900',
      rol_id: 6,
      centro_salud_id: '6'
    });
    assert.strictEqual(okRes.status, 201, `POST /register rol 6 debe devolver 201: ${JSON.stringify(okRes.body)}`);
    createdUserId = okRes.body.id;

    // 3. Login del usuario recién creado -> debe retornar medico_nombre, cedula, especialidad, registro_mms, registro_cm
    const loginRes = await reqJson(port, 'POST', '/api/users/login', null, {
      usuario: username,
      password: 'Password123'
    });
    assert.strictEqual(loginRes.status, 200);
    assert.strictEqual(loginRes.body.user.medico_nombre, 'CARLOS PÉREZ');
    assert.strictEqual(loginRes.body.user.cedula, '14567890');
    assert.strictEqual(loginRes.body.user.especialidad, 'PEDIATRÍA');
    assert.strictEqual(loginRes.body.user.registro_mms, 'MMS-7788');
    assert.strictEqual(loginRes.body.user.registro_cm, 'CM-9900');

    const tokenUser = loginRes.body.token;

    // 4. GET /api/users/me y GET /api/referencias/catalogos -> usuario_config debe traer todo precargado
    const meRes = await reqJson(port, 'GET', '/api/users/me', tokenUser);
    assert.strictEqual(meRes.status, 200);
    assert.strictEqual(meRes.body.data.medico_nombre, 'CARLOS PÉREZ');
    assert.strictEqual(meRes.body.data.registro_cm, 'CM-9900');

    const catRes = await reqJson(port, 'GET', '/api/referencias/catalogos', tokenUser);
    assert.strictEqual(catRes.status, 200);
    assert.strictEqual(catRes.body.usuario_config.medico_nombre, 'CARLOS PÉREZ');
    assert.strictEqual(catRes.body.usuario_config.cedula, '14567890');
    assert.strictEqual(catRes.body.usuario_config.especialidad, 'PEDIATRÍA');
    assert.strictEqual(catRes.body.usuario_config.registro_mms, 'MMS-7788');
    assert.strictEqual(catRes.body.usuario_config.registro_cm, 'CM-9900');

    // 5. PUT /api/users/:id -> validar especialidad = OTRA sin especificar, luego actualizar válido
    const failUpd = await reqJson(port, 'PUT', `/api/users/${createdUserId}`, tokenAdmin, {
      usuario: username,
      nombres: 'CENTRO REGIONAL YARACUY',
      medico_nombre: 'CARLOS PÉREZ',
      cedula: '14567890',
      especialidad: 'OTRA',
      rol_id: 6,
      centro_salud_id: '6'
    });
    assert.strictEqual(failUpd.status, 400, 'Debe exigir especialidad_otra cuando especialidad es OTRA');

    const okUpd = await reqJson(port, 'PUT', `/api/users/${createdUserId}`, tokenAdmin, {
      usuario: username,
      nombres: 'CENTRO REGIONAL YARACUY',
      medico_nombre: 'MARÍA GÓMEZ',
      cedula: '15678901',
      especialidad: 'OTRA',
      especialidad_otra: 'CARDIOLOGÍA PEDIÁTRICA',
      registro_mms: 'MMS-1122',
      registro_cm: 'CM-3344',
      rol_id: 6,
      centro_salud_id: '6'
    });
    assert.strictEqual(okUpd.status, 200);

    const meRes2 = await reqJson(port, 'GET', '/api/users/me', tokenUser);
    assert.strictEqual(meRes2.body.data.medico_nombre, 'MARÍA GÓMEZ');
    assert.strictEqual(meRes2.body.data.especialidad_otra, 'CARDIOLOGÍA PEDIÁTRICA');

    console.log('QA Usuario rol 6 Médico Remitente (validación obligatoria + precarga /me y /catalogos): PASS');
  } finally {
    if (createdUserId) {
      await db.query('DELETE FROM users WHERE id = ?', [createdUserId]).catch(() => {});
    }
    server.close();
    await db.end();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Fallo QA Usuario Centro Referencia:', err);
    process.exit(1);
  });

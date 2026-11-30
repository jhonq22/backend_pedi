const db = require('../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

// 1. LOGIN
const login = async (req, res) => {
    const { usuario, password } = req.body;
    try {
        if (!usuario || !password) {
            return res.status(400).json({ message: 'Usuario y contraseña requeridos' });
        }

        const [rows] = await db.query(
            `SELECT u.id, u.usuario, u.password, u.nombres, u.medico_nombre, u.cedula, u.especialidad, u.especialidad_otra,
                    u.registro_mms, u.registro_cm, u.rol_id, u.centro_salud_id, u.estatus, r.rol 
             FROM users u 
             LEFT JOIN roles r ON u.rol_id = r.id 
             WHERE u.usuario = ?`,
            [usuario]
        );

        if (rows.length === 0) {
            return res.status(404).json({ message: 'Usuario no encontrado' });
        }

        const user = rows[0];

        if (user.estatus === 0) {
            return res.status(403).json({ message: 'Usuario inactivo. Contacte al administrador' });
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({ message: 'Contraseña incorrecta' });
        }

        // Generar Token JWT
        const token = jwt.sign(
            {
                id: user.id,
                usuario: user.usuario,
                nombres: user.nombres,
                rol: user.rol,
                rol_id: user.rol_id,
                centro_salud_id: user.centro_salud_id || null
            },
            process.env.JWT_SECRET || 'secret_key_123',
            { expiresIn: '8h' }
        );

        res.json({
            message: 'Login exitoso',
            token,
            user: {
                id: user.id,
                usuario: user.usuario,
                nombres: user.nombres,
                medico_nombre: user.medico_nombre || '',
                cedula: user.cedula || '',
                especialidad: user.especialidad || '',
                especialidad_otra: user.especialidad_otra || '',
                registro_mms: user.registro_mms || '',
                registro_cm: user.registro_cm || '',
                rol: user.rol,
                rol_id: user.rol_id,
                centro_salud_id: user.centro_salud_id || null
            }
        });
    } catch (error) {
        console.error('Error en login:', error);
        res.status(500).json({ error: error.message });
    }
};

const SOLO_LETRAS_REGEX = /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ]+(?:\s+[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ]+)*$/;

const validarYNormalizarMedicoCentroRef = (body = {}) => {
    const rolNum = Number(body.rol_id);
    if (rolNum !== 6) {
        return {
            ok: true,
            medico_nombre: null,
            cedula: null,
            especialidad: null,
            especialidad_otra: null,
            registro_mms: null,
            registro_cm: null
        };
    }

    const centroVal = body.centro_salud_id !== undefined && body.centro_salud_id !== null
        ? String(body.centro_salud_id).replace(/[\[\]\s"]/g, '').trim()
        : '';
    if (!centroVal) {
        return { ok: false, message: 'Debe seleccionar el Centro de Salud / Referencia para el rol Centro de Referencia.' };
    }

    const medicoNombre = String(body.medico_nombre || '').trim().slice(0, 150);
    if (!medicoNombre) {
        return { ok: false, message: 'Debe ingresar el nombre y apellidos del médico remitente para el rol Centro de Referencia.' };
    }
    if (!SOLO_LETRAS_REGEX.test(medicoNombre)) {
        return { ok: false, message: 'El nombre del médico remitente solo debe contener letras y acentos.' };
    }

    const cedulaDigits = String(body.cedula || '').replace(/\D/g, '').slice(0, 20);
    if (!cedulaDigits || cedulaDigits.length < 5) {
        return { ok: false, message: 'Debe ingresar la cédula del médico remitente (solo números, mínimo 5 dígitos).' };
    }

    const esp = String(body.especialidad || '').trim().slice(0, 100);
    if (!esp) {
        return { ok: false, message: 'Debe seleccionar la especialidad del médico remitente.' };
    }

    const esOtraEsp = esp.toUpperCase() === 'OTRA';
    const espOtra = esOtraEsp ? String(body.especialidad_otra || '').trim().slice(0, 150) : null;
    if (esOtraEsp && !espOtra) {
        return { ok: false, message: 'Debe especificar la especialidad del médico remitente.' };
    }

    const regMms = body.registro_mms ? String(body.registro_mms).trim().slice(0, 80) : null;
    const regCm = body.registro_cm ? String(body.registro_cm).trim().slice(0, 80) : null;

    return {
        ok: true,
        medico_nombre: medicoNombre,
        cedula: cedulaDigits,
        especialidad: esp,
        especialidad_otra: espOtra || null,
        registro_mms: regMms || null,
        registro_cm: regCm || null
    };
};

// 2. CRUD: Crear Usuario
const createUser = async (req, res) => {
    const {
        usuario,
        password,
        nombres,
        rol_id,
        centro_salud_id
    } = req.body;
    try {
        if (!usuario || !password || !nombres) {
            return res.status(400).json({ message: 'Todos los campos son obligatorios' });
        }

        const medicoVal = validarYNormalizarMedicoCentroRef(req.body);
        if (!medicoVal.ok) {
            return res.status(400).json({ message: medicoVal.message });
        }

        // Verificar si el usuario ya existe
        const [existing] = await db.query('SELECT id FROM users WHERE usuario = ?', [usuario]);
        if (existing.length > 0) {
            return res.status(400).json({ message: 'El usuario o correo ya está registrado' });
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        const centroSaludFinal = centro_salud_id !== undefined ? centro_salud_id : null;

        const [result] = await db.query(
            `INSERT INTO users (usuario, password, nombres, medico_nombre, cedula, especialidad, especialidad_otra, registro_mms, registro_cm, rol_id, centro_salud_id, estatus)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
            [
                usuario,
                hashedPassword,
                nombres,
                medicoVal.medico_nombre,
                medicoVal.cedula,
                medicoVal.especialidad,
                medicoVal.especialidad_otra,
                medicoVal.registro_mms,
                medicoVal.registro_cm,
                rol_id || 2,
                centroSaludFinal
            ]
        );

        res.status(201).json({ message: 'Usuario creado exitosamente', id: result.insertId });
    } catch (error) {
        console.error('Error creando usuario:', error);
        res.status(500).json({ error: error.message });
    }
};

// 3. Obtener Todos los Usuarios
const getUsers = async (req, res) => {
    try {
        const [rows] = await db.query(`
            SELECT 
                u.id, 
                u.usuario, 
                u.nombres, 
                u.medico_nombre,
                u.cedula,
                u.especialidad,
                u.especialidad_otra,
                u.registro_mms,
                u.registro_cm,
                u.rol_id, 
                u.centro_salud_id,
                r.rol, 
                u.estatus as estatus_usuario
            FROM users u 
            LEFT JOIN roles r ON u.rol_id = r.id
            ORDER BY u.id DESC
        `);

        res.json(rows);
    } catch (error) {
        console.error('Error obteniendo usuarios:', error);
        res.status(500).json({ error: error.message });
    }
};

// 4. Actualizar Usuario
const updateUser = async (req, res) => {
    const { id } = req.params;
    const {
        nombres,
        rol_id,
        usuario,
        centro_salud_id
    } = req.body;
    try {
        if (!usuario || !nombres) {
            return res.status(400).json({ message: 'Usuario y nombre completo son obligatorios' });
        }

        const medicoVal = validarYNormalizarMedicoCentroRef(req.body);
        if (!medicoVal.ok) {
            return res.status(400).json({ message: medicoVal.message });
        }

        const centroSaludFinal = centro_salud_id !== undefined ? centro_salud_id : null;
        await db.query(
            `UPDATE users SET nombres = ?, medico_nombre = ?, cedula = ?, especialidad = ?, especialidad_otra = ?,
                              registro_mms = ?, registro_cm = ?, rol_id = ?, usuario = ?, centro_salud_id = ?
             WHERE id = ?`,
            [
                nombres,
                medicoVal.medico_nombre,
                medicoVal.cedula,
                medicoVal.especialidad,
                medicoVal.especialidad_otra,
                medicoVal.registro_mms,
                medicoVal.registro_cm,
                rol_id,
                usuario,
                centroSaludFinal,
                id
            ]
        );
        res.json({ message: 'Usuario actualizado correctamente' });
    } catch (error) {
        console.error('Error actualizando usuario:', error);
        res.status(500).json({ error: error.message });
    }
};

// 5. Actualizar Contraseña
const updatePassword = async (req, res) => {
    const { id } = req.params;
    const { password } = req.body;
    try {
        if (!password || password.length < 6) {
            return res.status(400).json({ message: 'La contraseña debe tener al menos 6 caracteres' });
        }
        const hashedPassword = await bcrypt.hash(password, 10);
        await db.query('UPDATE users SET password = ? WHERE id = ?', [hashedPassword, id]);
        res.json({ message: 'Contraseña actualizada con éxito' });
    } catch (error) {
        console.error('Error actualizando contraseña:', error);
        res.status(500).json({ error: error.message });
    }
};

// 5b. Cambiar Propia Contraseña (Cualquier usuario autenticado)
const changeOwnPassword = async (req, res) => {
    const userId = req.usuario?.id;
    const { currentPassword, newPassword } = req.body || {};
    try {
        if (!userId) {
            return res.status(401).json({ message: 'Sesión no válida.' });
        }
        if (!currentPassword || !newPassword) {
            return res.status(400).json({ message: 'Debe ingresar la contraseña actual y la nueva contraseña.' });
        }
        if (String(newPassword).length < 6) {
            return res.status(400).json({ message: 'La nueva contraseña debe tener al menos 6 caracteres.' });
        }

        const [rows] = await db.query('SELECT id, password FROM users WHERE id = ? LIMIT 1', [userId]);
        if (rows.length === 0) {
            return res.status(404).json({ message: 'Usuario no encontrado.' });
        }

        const isMatch = await bcrypt.compare(String(currentPassword), rows[0].password);
        if (!isMatch) {
            return res.status(400).json({ message: 'La contraseña actual es incorrecta.' });
        }

        const hashedPassword = await bcrypt.hash(String(newPassword), 10);
        await db.query('UPDATE users SET password = ? WHERE id = ?', [hashedPassword, userId]);
        res.json({ status: 'success', message: 'Su contraseña ha sido actualizada correctamente.' });
    } catch (error) {
        console.error('Error cambiando contraseña propia:', error);
        res.status(500).json({ message: 'Error interno al cambiar la contraseña.', error: error.message });
    }
};

// 6. Cambiar Estado / Desactivar Usuario
const deleteUser = async (req, res) => {
    const { id } = req.params;
    try {
        // Toggle de estatus (si está en 1 pasa a 0, si está en 0 pasa a 1)
        await db.query('UPDATE users SET estatus = IF(estatus = 1, 0, 1) WHERE id = ?', [id]);
        res.json({ message: 'Estado del usuario actualizado' });
    } catch (error) {
        console.error('Error cambiando estado de usuario:', error);
        res.status(500).json({ error: error.message });
    }
};

// 6b. Obtener datos del usuario autenticado (precarga médico remitente / perfil)
const getUsuarioActual = async (req, res) => {
    const userId = req.usuario?.id;
    try {
        if (!userId) {
            return res.status(401).json({ status: 'error', message: 'Sesión no válida.' });
        }
        const [rows] = await db.query(
            `SELECT u.id, u.usuario, u.nombres, u.medico_nombre, u.cedula, u.especialidad, u.especialidad_otra,
                    u.registro_mms, u.registro_cm, u.rol_id, u.centro_salud_id, r.rol
             FROM users u
             LEFT JOIN roles r ON u.rol_id = r.id
             WHERE u.id = ? LIMIT 1`,
            [userId]
        );
        if (rows.length === 0) {
            return res.status(404).json({ status: 'error', message: 'Usuario no encontrado.' });
        }
        const u = rows[0];
        res.json({
            status: 'success',
            data: {
                id: u.id,
                usuario: u.usuario,
                nombres: u.nombres || '',
                medico_nombre: u.medico_nombre || '',
                cedula: u.cedula || '',
                especialidad: u.especialidad || '',
                especialidad_otra: u.especialidad_otra || '',
                registro_mms: u.registro_mms || '',
                registro_cm: u.registro_cm || '',
                rol: u.rol || null,
                rol_id: u.rol_id,
                centro_salud_id: u.centro_salud_id || null
            }
        });
    } catch (error) {
        console.error('Error al obtener usuario autenticado:', error);
        res.status(500).json({ status: 'error', message: 'Error al consultar usuario actual', error: error.message });
    }
};

// 7. Obtener Roles Disponibles
const getRoles = async (req, res) => {
    try {
        const [rows] = await db.query('SELECT id, rol FROM roles WHERE estatus = 1');
        res.json(rows);
    } catch (error) {
        // Si la tabla roles no existe o falla, devolver roles por defecto
        res.json([
            { id: 1, rol: 'Administrador' },
            { id: 2, rol: 'Usuario' }
        ]);
    }
};

module.exports = {
    login,
    createUser,
    getUsers,
    getUsuarioActual,
    updateUser,
    updatePassword,
    changeOwnPassword,
    deleteUser,
    getRoles
};
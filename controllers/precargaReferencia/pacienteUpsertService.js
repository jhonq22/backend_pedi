// backend/controllers/precargaReferencia/pacienteUpsertService.js

const SOLO_LETRAS_NOMBRE_REGEX = /^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ]+(?:\s+[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ]+)*$/;

const validarNombreSoloLetras = (valor, etiqueta) => {
    const clean = String(valor || '').trim();
    if (!clean) return;
    if (!SOLO_LETRAS_NOMBRE_REGEX.test(clean)) {
        const err = new Error(`${etiqueta} solo debe contener letras y acentos (sin números ni caracteres especiales).`);
        err.statusCode = 400;
        throw err;
    }
};

const splitNombreCompleto = (texto) => {
    const clean = String(texto || '').trim().replace(/\s+/g, ' ');
    if (!clean) return { primero: '', segundo: null };
    const parts = clean.split(' ');
    return {
        primero: parts[0],
        segundo: parts.length > 1 ? parts.slice(1).join(' ') : null
    };
};

const calcularEdadNumericaSimple = (fechaNacStr, fechaRefStr) => {
    if (!fechaNacStr) return { edad: null, unidad: 'años' };
    const birth = new Date(fechaNacStr);
    const ref = fechaRefStr ? new Date(fechaRefStr) : new Date();
    if (isNaN(birth.getTime()) || isNaN(ref.getTime()) || birth > ref) {
        return { edad: null, unidad: 'años' };
    }
    const diffDays = Math.floor((ref - birth) / 86400000);
    if (diffDays < 60) return { edad: Math.max(0, diffDays), unidad: 'días' };
    let months = (ref.getFullYear() - birth.getFullYear()) * 12 + (ref.getMonth() - birth.getMonth());
    if (ref.getDate() < birth.getDate()) months--;
    if (months < 12) return { edad: Math.max(1, months), unidad: 'meses' };
    return { edad: Math.floor(months / 12), unidad: 'años' };
};

const isValidCalendarDateYMD = (val) => {
    if (!val) return false;
    const s = String(val).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const [y, m, d] = s.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

const normalizarTipoDocEntrada = (rawTipo, prefijo, numDoc) => {
    const t = String(rawTipo || '').trim();
    const low = t.toLowerCase();
    const prefRaw = String(prefijo || '').trim().toUpperCase();
    let docPrefijo = prefRaw === 'E' ? 'E' : 'V';

    if (!t || low === 'no indicado') {
        return numDoc
            ? { tipoDoc: 'Cédula', docPrefijo }
            : { tipoDoc: 'Sin documento', docPrefijo: null };
    }
    if (low === 'cédula' || low === 'cedula') {
        return { tipoDoc: 'Cédula', docPrefijo };
    }
    if (low === 'cédula v' || low === 'cedula v') {
        return { tipoDoc: 'Cédula', docPrefijo: 'V' };
    }
    if (low === 'cédula e' || low === 'cedula e') {
        return { tipoDoc: 'Cédula', docPrefijo: 'E' };
    }
    if (low === 'no cédulado' || low === 'no cedulado' || low === 'no_posee') {
        return { tipoDoc: 'No Cédulado', docPrefijo: null };
    }
    if (low === 'sin documento') {
        return { tipoDoc: 'Sin documento', docPrefijo: null };
    }
    if (low === 'pasaporte') {
        return { tipoDoc: 'Pasaporte', docPrefijo: null };
    }
    return { tipoDoc: t.slice(0, 50), docPrefijo: null };
};

const generarHCILProvisional = (tipoDoc, numDoc, cedMadrePrefijo, cedMadreNum, numHijo) => {
    const cleanDoc = String(numDoc || '').trim().toUpperCase().replace(/\s+/g, '');
    const tipoLower = String(tipoDoc || '').toLowerCase();
    if (
        cleanDoc &&
        !tipoLower.includes('sin documento') &&
        !tipoLower.includes('no cédul') &&
        !tipoLower.includes('no cedul') &&
        tipoLower !== 'no_posee'
    ) {
        return cleanDoc.slice(0, 30);
    }
    if (cedMadreNum) {
        const digits = String(cedMadreNum).replace(/\D/g, '');
        if (digits.length >= 5 && digits.length <= 8) {
            const pref = String(cedMadrePrefijo || 'V').trim().toUpperCase();
            const prefSinV = pref === 'E' ? 'E' : '';
            return `${prefSinV}${digits}${numHijo || 1}R`.slice(0, 30);
        }
    }
    return `${Date.now().toString().slice(-8)}`;
};

/**
 * Busca si el paciente ya existe y realiza UPDATE si existe o INSERT si no existe.
 */
const upsertPacienteYRepresentante = async (connection, body, audit, options = {}) => {
    const { allowIdentityUpdate = false } = options;
    const {
        paciente_id,
        paciente_nombres,
        paciente_apellidos,
        paciente_primer_nombre,
        paciente_segundo_nombre,
        paciente_primer_apellido,
        paciente_segundo_apellido,
        primer_nombre,
        segundo_nombre,
        primer_apellido,
        segundo_apellido,
        paciente_tipo_documento,
        paciente_doc_prefijo,
        prefijo_documento,
        paciente_num_documento,
        paciente_fecha_nacimiento,
        paciente_sexo_registrado,
        paciente_nacionalidad,
        paciente_nacionalidades,
        pais_nacimiento,
        estado_nacimiento_id,
        estado_nacimiento,
        ciudad_nacimiento_id,
        ciudad_nacimiento,
        municipio_nacimiento_id,
        municipio_nacimiento,
        parroquia_nacimiento_id,
        parroquia_nacimiento,
        lugar_nacimiento_otro,
        domicilio_estado,
        domicilio_municipio,
        domicilio_parroquia,
        domicilio_direccion,
        fecha_referencia,
        representante_primer_nombre,
        representante_segundo_nombre,
        representante_primer_apellido,
        representante_segundo_apellido,
        contacto_primer_nombre,
        contacto_segundo_nombre,
        contacto_primer_apellido,
        contacto_segundo_apellido,
        representante_nombres,
        representante_apellidos,
        representante_nacionalidad,
        contacto_nacionalidad,
        representante_parentesco,
        representante_parentesco_otro,
        representante_doc_prefijo,
        contacto_prefijo_documento,
        representante_doc_numero,
        representante_movil,
        representante_telefono,
        representante_telefono_adicional,
        contacto_telefono_principal,
        contacto_telefono_secundario,
        contacto_telefono_adicional,
        representante_email
    } = body;

    const pNom1 = paciente_primer_nombre ?? primer_nombre;
    const pNom2 = paciente_segundo_nombre ?? segundo_nombre;
    const pApe1 = paciente_primer_apellido ?? primer_apellido;
    const pApe2 = paciente_segundo_apellido ?? segundo_apellido;

    const nombresSplit = pNom1 !== undefined && String(pNom1).trim() !== ''
        ? {
            primero: String(pNom1).trim().slice(0, 60),
            segundo: pNom2 && String(pNom2).trim() !== '' ? String(pNom2).trim().slice(0, 60) : null
        }
        : splitNombreCompleto(paciente_nombres);

    const apellidosSplit = pApe1 !== undefined && String(pApe1).trim() !== ''
        ? {
            primero: String(pApe1).trim().slice(0, 60),
            segundo: pApe2 && String(pApe2).trim() !== '' ? String(pApe2).trim().slice(0, 60) : null
        }
        : splitNombreCompleto(paciente_apellidos);

    if (nombresSplit.primero) nombresSplit.primero = nombresSplit.primero.slice(0, 60);
    if (nombresSplit.segundo) nombresSplit.segundo = nombresSplit.segundo.slice(0, 60);
    if (apellidosSplit.primero) apellidosSplit.primero = apellidosSplit.primero.slice(0, 60);
    if (apellidosSplit.segundo) apellidosSplit.segundo = apellidosSplit.segundo.slice(0, 60);

    if (!nombresSplit.primero || !apellidosSplit.primero) {
        const err = new Error('El primer nombre y primer apellido del paciente son obligatorios.');
        err.statusCode = 400;
        throw err;
    }

    validarNombreSoloLetras(nombresSplit.primero, 'El primer nombre del paciente');
    validarNombreSoloLetras(nombresSplit.segundo, 'El segundo nombre del paciente');
    validarNombreSoloLetras(apellidosSplit.primero, 'El primer apellido del paciente');
    validarNombreSoloLetras(apellidosSplit.segundo, 'El segundo apellido del paciente');

    const { tipoDoc, docPrefijo: pacienteDocPrefijo } = normalizarTipoDocEntrada(
        paciente_tipo_documento,
        paciente_doc_prefijo || prefijo_documento,
        paciente_num_documento
    );
    const tipoLower = tipoDoc.toLowerCase();
    const isSinDoc =
        !tipoDoc ||
        tipoLower.includes('sin documento') ||
        tipoLower.includes('no cédul') ||
        tipoLower.includes('no cedul') ||
        tipoLower === 'no_posee';

    const numDoc = (!isSinDoc && paciente_num_documento && String(paciente_num_documento).trim() !== '')
        ? String(paciente_num_documento).trim().toUpperCase().slice(0, 30)
        : null;

    const rawFechaNac = paciente_fecha_nacimiento ? String(paciente_fecha_nacimiento).trim() : '';
    let fechaNac = null;
    if (rawFechaNac) {
        if (!isValidCalendarDateYMD(rawFechaNac)) {
            const err = new Error('La fecha de nacimiento no es válida.');
            err.statusCode = 400;
            throw err;
        }
        const hoy = new Date();
        const hoyStr = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
        if (rawFechaNac > hoyStr) {
            const err = new Error('La fecha de nacimiento no puede ser posterior a la fecha actual.');
            err.statusCode = 400;
            throw err;
        }
        fechaNac = rawFechaNac;
    }

    const sexo = paciente_sexo_registrado ? String(paciente_sexo_registrado).trim().slice(0, 20) : null;

    // Nacionalidades múltiples (igual a Información de Salud)
    let listaNacionalidades = [];
    if (Array.isArray(paciente_nacionalidades)) {
        listaNacionalidades = paciente_nacionalidades.map(x => String(x || '').trim()).filter(Boolean);
    } else if (typeof paciente_nacionalidades === 'string' && paciente_nacionalidades.trim() !== '') {
        try {
            const parsed = JSON.parse(paciente_nacionalidades);
            if (Array.isArray(parsed)) listaNacionalidades = parsed.map(x => String(x || '').trim()).filter(Boolean);
        } catch {
            listaNacionalidades = paciente_nacionalidades.split(',').map(x => x.trim()).filter(Boolean);
        }
    }
    if (listaNacionalidades.length === 0 && paciente_nacionalidad && String(paciente_nacionalidad).trim() !== '') {
        listaNacionalidades = [String(paciente_nacionalidad).trim()];
    }
    const nacionalidad = listaNacionalidades.length > 0 ? listaNacionalidades[0].slice(0, 100) : null;
    const nacionalidadesJson = listaNacionalidades.length > 0 ? JSON.stringify(listaNacionalidades) : null;

    // Lugar de nacimiento
    const paisNac = pais_nacimiento ? String(pais_nacimiento).trim().slice(0, 100) : 'Venezuela';
    const esNacVen = paisNac.toLowerCase() === 'venezuela';
    const estadoNacId = esNacVen && estado_nacimiento_id ? Number(estado_nacimiento_id) : null;
    const estadoNac = estado_nacimiento ? String(estado_nacimiento).trim().slice(0, 100) : null;
    const ciudadNacId = esNacVen && ciudad_nacimiento_id ? Number(ciudad_nacimiento_id) : null;
    const ciudadNac = ciudad_nacimiento ? String(ciudad_nacimiento).trim().slice(0, 100) : null;
    const municipioNacId = esNacVen && municipio_nacimiento_id ? Number(municipio_nacimiento_id) : null;
    const municipioNac = municipio_nacimiento ? String(municipio_nacimiento).trim().slice(0, 100) : null;
    const parroquiaNacId = esNacVen && parroquia_nacimiento_id ? Number(parroquia_nacimiento_id) : null;
    const parroquiaNac = parroquia_nacimiento ? String(parroquia_nacimiento).trim().slice(0, 100) : null;
    const lugarNacOtro = !esNacVen && lugar_nacimiento_otro ? String(lugar_nacimiento_otro).trim().slice(0, 150) : null;

    // Regla de extranjero (Slide 4): cuando es extranjero (país de nacimiento != Venezuela
    // o nacionalidad sin Venezuela), desactivar ubicación territorial nacional y conservar dirección manual.
    const tieneNacionalidadVen = listaNacionalidades.length === 0
        ? esNacVen
        : listaNacionalidades.some(n => String(n).trim().toLowerCase().includes('venez'));
    const esPacienteExtranjero = !esNacVen || !tieneNacionalidadVen;

    const estadoRes = esPacienteExtranjero ? null : (domicilio_estado ? String(domicilio_estado).trim().slice(0, 100) : null);
    const municipioRes = esPacienteExtranjero ? null : (domicilio_municipio ? String(domicilio_municipio).trim().slice(0, 100) : null);
    const parroquiaRes = esPacienteExtranjero ? null : (domicilio_parroquia ? String(domicilio_parroquia).trim().slice(0, 100) : null);
    const direccionRes = domicilio_direccion ? String(domicilio_direccion).trim().slice(0, 500) : null;

    const { edad: edadNum, unidad: unidadEdad } = calcularEdadNumericaSimple(fechaNac, fecha_referencia);

    // Datos representante (4 campos separados + compatibilidad con nombres/apellidos combinados)
    const rNom1 = representante_primer_nombre ?? contacto_primer_nombre;
    const rNom2 = representante_segundo_nombre ?? contacto_segundo_nombre;
    const rApe1 = representante_primer_apellido ?? contacto_primer_apellido;
    const rApe2 = representante_segundo_apellido ?? contacto_segundo_apellido;

    const repNombresSplit = rNom1 !== undefined && String(rNom1).trim() !== ''
        ? {
            primero: String(rNom1).trim().slice(0, 60),
            segundo: rNom2 && String(rNom2).trim() !== '' ? String(rNom2).trim().slice(0, 60) : null
        }
        : splitNombreCompleto(representante_nombres);

    const repApellidosSplit = rApe1 !== undefined && String(rApe1).trim() !== ''
        ? {
            primero: String(rApe1).trim().slice(0, 60),
            segundo: rApe2 && String(rApe2).trim() !== '' ? String(rApe2).trim().slice(0, 60) : null
        }
        : splitNombreCompleto(representante_apellidos);

    const repPrimerNombre = repNombresSplit.primero ? repNombresSplit.primero.slice(0, 60) : null;
    const repSegundoNombre = repNombresSplit.segundo ? repNombresSplit.segundo.slice(0, 60) : null;
    const repPrimerApellido = repApellidosSplit.primero ? repApellidosSplit.primero.slice(0, 60) : null;
    const repSegundoApellido = repApellidosSplit.segundo ? repApellidosSplit.segundo.slice(0, 60) : null;

    validarNombreSoloLetras(repPrimerNombre, 'El primer nombre del representante');
    validarNombreSoloLetras(repSegundoNombre, 'El segundo nombre del representante');
    validarNombreSoloLetras(repPrimerApellido, 'El primer apellido del representante');
    validarNombreSoloLetras(repSegundoApellido, 'El segundo apellido del representante');

    const repNombres = [repPrimerNombre, repSegundoNombre].filter(Boolean).join(' ').slice(0, 120) || null;
    const repApellidos = [repPrimerApellido, repSegundoApellido].filter(Boolean).join(' ').slice(0, 120) || null;
    const repNacionalidadRaw = representante_nacionalidad ?? contacto_nacionalidad;
    const repNacionalidad = repNacionalidadRaw ? String(repNacionalidadRaw).trim().slice(0, 100) : null;
    const repParentesco = representante_parentesco ? String(representante_parentesco).trim().slice(0, 50) : null;
    const repParentescoOtro = repParentesco && repParentesco.toLowerCase() === 'otro' && representante_parentesco_otro
        ? String(representante_parentesco_otro).trim().slice(0, 50)
        : null;
    const repDocPrefijo = String(representante_doc_prefijo || contacto_prefijo_documento || 'V').trim().toUpperCase() === 'E' ? 'E' : 'V';
    const repDocRawDigits = representante_doc_numero ? String(representante_doc_numero).replace(/\D/g, '') : '';
    const repDoc = repDocRawDigits ? repDocRawDigits.slice(0, 35) : null;
    const repDocValidoHcil = (repDocRawDigits.length >= 5 && repDocRawDigits.length <= 8) ? repDocRawDigits : null;
    const precargaCedulaMadrePref = (isSinDoc && repDocValidoHcil) ? repDocPrefijo : null;
    const precargaCedulaMadreNum = (isSinDoc && repDocValidoHcil) ? repDocValidoHcil : null;
    const precargaEsCedulaMadre = (isSinDoc && repDocValidoHcil) ? 1 : 0;
    const precargaNumHijo = (isSinDoc && repDocValidoHcil) ? 1 : null;
    const repTipoDoc = 'Cédula';
    const repMovilRaw = representante_movil ?? contacto_telefono_principal;
    const repFijoRaw = representante_telefono ?? contacto_telefono_secundario;
    const repAdicionalRaw = representante_telefono_adicional ?? contacto_telefono_adicional;
    const repMovil = repMovilRaw ? String(repMovilRaw).trim().slice(0, 25) : null;
    const repFijo = repFijoRaw ? String(repFijoRaw).trim().slice(0, 20) : null;
    const repAdicional = repAdicionalRaw ? String(repAdicionalRaw).trim().slice(0, 20) : null;
    const repEmail = representante_email ? String(representante_email).trim().slice(0, 254) : null;

    const telPrincipalFinal = repMovil || repFijo || repAdicional || null;
    const telSecundarioFinal = repMovil ? repFijo : (repFijo ? repAdicional : null);
    const telAdicionalFinal = (repMovil && repAdicional) ? repAdicional : null;

    // Resolver IDs opcionales de catálogos
    let sexoId = null;
    if (sexo) {
        const [sexRows] = await connection.query(
            "SELECT id FROM lista_tipo_general WHERE tipo = 'sexo' AND LOWER(nombre) = LOWER(?) LIMIT 1",
            [sexo]
        );
        if (sexRows.length > 0) sexoId = sexRows[0].id;
    }

    let parentescoId = null;
    if (repParentesco) {
        const [parRows] = await connection.query(
            "SELECT id FROM lista_tipo_general WHERE tipo = 'parentesco' AND LOWER(nombre) LIKE LOWER(?) LIMIT 1",
            [`%${repParentesco.split('/')[0].trim()}%`]
        );
        if (parRows.length > 0) parentescoId = parRows[0].id;
    }

    // 1. Buscar paciente existente
    let existingPaciente = null;
    if (paciente_id) {
        const [rows] = await connection.query('SELECT id, numero_historia_clinica FROM paciente WHERE id = ? LIMIT 1', [paciente_id]);
        if (rows.length > 0) existingPaciente = rows[0];
    }

    if (!existingPaciente && numDoc) {
        const [rows] = await connection.query(
            'SELECT id, numero_historia_clinica FROM paciente WHERE UPPER(numero_documento) = UPPER(?) AND estatus = 1 LIMIT 1',
            [numDoc]
        );
        if (rows.length > 0) existingPaciente = rows[0];
    }

    if (!existingPaciente && !numDoc && fechaNac) {
        const [rows] = await connection.query(
            `SELECT id, numero_historia_clinica FROM paciente 
             WHERE LOWER(primer_nombre) = LOWER(?) 
               AND LOWER(primer_apellido) = LOWER(?) 
               AND fecha_nacimiento = ? 
               AND (numero_documento IS NULL OR TRIM(numero_documento) = '')
               AND estatus = 1
             LIMIT 1`,
            [nombresSplit.primero, apellidosSplit.primero, fechaNac]
        );
        if (rows.length > 0) existingPaciente = rows[0];
    }

    if (existingPaciente && numDoc) {
        const [dupDocRows] = await connection.query(
            `SELECT id FROM paciente 
             WHERE UPPER(TRIM(numero_documento)) = UPPER(?) 
               AND LOWER(TRIM(COALESCE(tipo_documento, ''))) = LOWER(?)
               AND id != ? 
               AND estatus = 1 
             LIMIT 1`,
            [numDoc, tipoDoc, existingPaciente.id]
        );
        if (dupDocRows.length > 0) {
            const err = new Error(`Ya existe otro paciente registrado con el documento ${tipoDoc} ${numDoc}.`);
            err.statusCode = 400;
            throw err;
        }
    }

    let finalPacienteId;
    let finalHc;
    let creado = false;

    if (existingPaciente) {
        finalPacienteId = existingPaciente.id;
        finalHc = existingPaciente.numero_historia_clinica;

        const updateSql = allowIdentityUpdate
            ? `UPDATE paciente SET
                tipo_documento = ?,
                prefijo_documento = ?,
                numero_documento = ?,
                es_cedula_madre = CASE WHEN ? = 1 THEN 1 ELSE es_cedula_madre END,
                cedula_madre_prefijo = COALESCE(cedula_madre_prefijo, ?),
                cedula_madre_numero = COALESCE(cedula_madre_numero, ?),
                numero_hijo = COALESCE(numero_hijo, ?),
                primer_nombre = ?,
                segundo_nombre = ?,
                primer_apellido = ?,
                segundo_apellido = ?,
                fecha_nacimiento = COALESCE(?, fecha_nacimiento),
                edad_informada = COALESCE(?, edad_informada),
                unidad_edad_informada = COALESCE(?, unidad_edad_informada),
                sexo_id = ?,
                sexo = COALESCE(?, sexo),
                nacionalidad = ?,
                nacionalidades = ?,
                pais_nacimiento = ?,
                estado_nacimiento_id = ?,
                estado_nacimiento = ?,
                ciudad_nacimiento_id = ?,
                ciudad_nacimiento = ?,
                municipio_nacimiento_id = ?,
                municipio_nacimiento = ?,
                parroquia_nacimiento_id = ?,
                parroquia_nacimiento = ?,
                lugar_nacimiento_otro = ?,
                estado_residencia = ?,
                municipio_residencia = ?,
                parroquia_residencia = ?,
                direccion_completa = ?,
                contacto_primer_nombre = COALESCE(?, contacto_primer_nombre),
                contacto_segundo_nombre = ?,
                contacto_primer_apellido = COALESCE(?, contacto_primer_apellido),
                contacto_segundo_apellido = ?,
                contacto_nombres = COALESCE(?, contacto_nombres),
                contacto_apellidos = COALESCE(?, contacto_apellidos),
                contacto_nacionalidad = ?,
                contacto_parentesco = COALESCE(?, contacto_parentesco),
                contacto_parentesco_otro = ?,
                contacto_tipo_documento = ?,
                contacto_prefijo_documento = ?,
                contacto_numero_documento = ?,
                contacto_telefono_principal = COALESCE(?, contacto_telefono_principal),
                contacto_telefono_secundario = ?,
                contacto_telefono_adicional = ?,
                contacto_correo_electronico = ?,
                audit_usu_id = ?,
                audit_ip = ?,
                audit_dep_id = ?
             WHERE id = ?`
            : `UPDATE paciente SET
                tipo_documento = COALESCE(?, tipo_documento),
                prefijo_documento = COALESCE(?, prefijo_documento),
                numero_documento = COALESCE(?, numero_documento),
                es_cedula_madre = CASE WHEN ? = 1 THEN 1 ELSE es_cedula_madre END,
                cedula_madre_prefijo = COALESCE(cedula_madre_prefijo, ?),
                cedula_madre_numero = COALESCE(cedula_madre_numero, ?),
                numero_hijo = COALESCE(numero_hijo, ?),
                primer_nombre = COALESCE(NULLIF(primer_nombre, ''), ?),
                segundo_nombre = COALESCE(NULLIF(segundo_nombre, ''), ?),
                primer_apellido = COALESCE(NULLIF(primer_apellido, ''), ?),
                segundo_apellido = COALESCE(NULLIF(segundo_apellido, ''), ?),
                fecha_nacimiento = COALESCE(fecha_nacimiento, ?),
                edad_informada = COALESCE(edad_informada, ?),
                unidad_edad_informada = COALESCE(unidad_edad_informada, ?),
                sexo_id = COALESCE(sexo_id, ?),
                sexo = COALESCE(NULLIF(sexo, ''), ?),
                nacionalidad = COALESCE(?, nacionalidad),
                nacionalidades = COALESCE(?, nacionalidades),
                pais_nacimiento = COALESCE(?, pais_nacimiento),
                estado_nacimiento_id = COALESCE(?, estado_nacimiento_id),
                estado_nacimiento = COALESCE(?, estado_nacimiento),
                ciudad_nacimiento_id = COALESCE(?, ciudad_nacimiento_id),
                ciudad_nacimiento = COALESCE(?, ciudad_nacimiento),
                municipio_nacimiento_id = COALESCE(?, municipio_nacimiento_id),
                municipio_nacimiento = COALESCE(?, municipio_nacimiento),
                parroquia_nacimiento_id = COALESCE(?, parroquia_nacimiento_id),
                parroquia_nacimiento = COALESCE(?, parroquia_nacimiento),
                lugar_nacimiento_otro = COALESCE(?, lugar_nacimiento_otro),
                estado_residencia = ?,
                municipio_residencia = ?,
                parroquia_residencia = ?,
                direccion_completa = COALESCE(?, direccion_completa),
                contacto_primer_nombre = COALESCE(?, contacto_primer_nombre),
                contacto_segundo_nombre = COALESCE(?, contacto_segundo_nombre),
                contacto_primer_apellido = COALESCE(?, contacto_primer_apellido),
                contacto_segundo_apellido = COALESCE(?, contacto_segundo_apellido),
                contacto_nombres = COALESCE(?, contacto_nombres),
                contacto_apellidos = COALESCE(?, contacto_apellidos),
                contacto_nacionalidad = COALESCE(?, contacto_nacionalidad),
                contacto_parentesco = COALESCE(?, contacto_parentesco),
                contacto_parentesco_otro = ?,
                contacto_tipo_documento = COALESCE(?, contacto_tipo_documento),
                contacto_prefijo_documento = COALESCE(?, contacto_prefijo_documento),
                contacto_numero_documento = COALESCE(?, contacto_numero_documento),
                contacto_telefono_principal = COALESCE(?, contacto_telefono_principal),
                contacto_telefono_secundario = ?,
                contacto_telefono_adicional = ?,
                contacto_correo_electronico = ?,
                audit_usu_id = ?,
                audit_ip = ?,
                audit_dep_id = ?
             WHERE id = ?`;

        await connection.query(
            updateSql,
            [
                tipoDoc,
                pacienteDocPrefijo,
                numDoc,
                precargaEsCedulaMadre,
                precargaCedulaMadrePref,
                precargaCedulaMadreNum,
                precargaNumHijo,
                nombresSplit.primero,
                nombresSplit.segundo,
                apellidosSplit.primero,
                apellidosSplit.segundo,
                fechaNac,
                edadNum,
                unidadEdad,
                sexoId,
                sexo,
                nacionalidad,
                nacionalidadesJson,
                paisNac,
                estadoNacId,
                estadoNac,
                ciudadNacId,
                ciudadNac,
                municipioNacId,
                municipioNac,
                parroquiaNacId,
                parroquiaNac,
                lugarNacOtro,
                estadoRes,
                municipioRes,
                parroquiaRes,
                direccionRes,
                repPrimerNombre,
                repSegundoNombre,
                repPrimerApellido,
                repSegundoApellido,
                repNombres,
                repApellidos,
                repNacionalidad,
                repParentesco,
                repParentescoOtro,
                repTipoDoc,
                repDocPrefijo,
                repDoc,
                telPrincipalFinal,
                telSecundarioFinal,
                telAdicionalFinal,
                repEmail,
                audit.audit_usu_id,
                audit.audit_ip,
                audit.audit_dep_id,
                finalPacienteId
            ]
        );
    } else {
        creado = true;
        finalHc = generarHCILProvisional(tipoDoc, numDoc, repDocPrefijo, repDocValidoHcil, 1);

        let attempt = 0;
        while (attempt < 5) {
            const [dupHc] = await connection.query('SELECT id FROM paciente WHERE numero_historia_clinica = ? LIMIT 1', [finalHc]);
            if (dupHc.length === 0) break;
            attempt++;
            const randSuffix = Math.floor(100 + Math.random() * 900);
            finalHc = `${Date.now().toString().slice(-6)}${randSuffix}`;
        }

        const [insPac] = await connection.query(
            `INSERT INTO paciente (
                numero_historia_clinica,
                tipo_documento,
                prefijo_documento,
                numero_documento,
                es_cedula_madre,
                cedula_madre_prefijo,
                cedula_madre_numero,
                numero_hijo,
                primer_nombre,
                segundo_nombre,
                primer_apellido,
                segundo_apellido,
                fecha_nacimiento,
                edad_informada,
                unidad_edad_informada,
                sexo_id,
                sexo,
                nacionalidad,
                nacionalidades,
                pais_nacimiento,
                estado_nacimiento_id,
                estado_nacimiento,
                ciudad_nacimiento_id,
                ciudad_nacimiento,
                municipio_nacimiento_id,
                municipio_nacimiento,
                parroquia_nacimiento_id,
                parroquia_nacimiento,
                lugar_nacimiento_otro,
                pais_residencia,
                estado_residencia,
                municipio_residencia,
                parroquia_residencia,
                direccion_completa,
                contacto_primer_nombre,
                contacto_segundo_nombre,
                contacto_primer_apellido,
                contacto_segundo_apellido,
                contacto_nombres,
                contacto_apellidos,
                contacto_nacionalidad,
                contacto_parentesco,
                contacto_parentesco_otro,
                contacto_tipo_documento,
                contacto_prefijo_documento,
                contacto_numero_documento,
                contacto_telefono_principal,
                contacto_telefono_secundario,
                contacto_telefono_adicional,
                contacto_correo_electronico,
                estatus,
                audit_usu_id,
                audit_ip,
                audit_dep_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Venezuela', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
            [
                finalHc,
                tipoDoc,
                pacienteDocPrefijo,
                numDoc,
                precargaEsCedulaMadre,
                precargaCedulaMadrePref,
                precargaCedulaMadreNum,
                precargaNumHijo,
                nombresSplit.primero,
                nombresSplit.segundo,
                apellidosSplit.primero,
                apellidosSplit.segundo,
                fechaNac,
                edadNum,
                unidadEdad,
                sexoId,
                sexo,
                nacionalidad,
                nacionalidadesJson,
                paisNac,
                estadoNacId,
                estadoNac,
                ciudadNacId,
                ciudadNac,
                municipioNacId,
                municipioNac,
                parroquiaNacId,
                parroquiaNac,
                lugarNacOtro,
                estadoRes,
                municipioRes,
                parroquiaRes,
                direccionRes,
                repPrimerNombre,
                repSegundoNombre,
                repPrimerApellido,
                repSegundoApellido,
                repNombres,
                repApellidos,
                repNacionalidad,
                repParentesco,
                repParentescoOtro,
                repTipoDoc,
                repDocPrefijo,
                repDoc,
                telPrincipalFinal,
                telSecundarioFinal,
                telAdicionalFinal,
                repEmail,
                audit.audit_usu_id,
                audit.audit_ip,
                audit.audit_dep_id
            ]
        );
        finalPacienteId = insPac.insertId;
    }

    // Sincronizar tabla secundaria paciente_contacto_responsable
    if (repNombres || repApellidos || telPrincipalFinal) {
        const [repRows] = await connection.query(
            'SELECT id FROM paciente_contacto_responsable WHERE paciente_id = ? AND estatus = 1 ORDER BY id ASC LIMIT 1',
            [finalPacienteId]
        );

        if (repRows.length > 0) {
            await connection.query(
                `UPDATE paciente_contacto_responsable SET
                    primer_nombre = COALESCE(?, primer_nombre),
                    segundo_nombre = ${allowIdentityUpdate ? '?' : 'COALESCE(?, segundo_nombre)'},
                    primer_apellido = COALESCE(?, primer_apellido),
                    segundo_apellido = ${allowIdentityUpdate ? '?' : 'COALESCE(?, segundo_apellido)'},
                    nombres = COALESCE(?, nombres),
                    apellidos = COALESCE(?, apellidos),
                    nacionalidad = ?,
                    parentesco_id = COALESCE(?, parentesco_id),
                    parentesco = COALESCE(?, parentesco),
                    parentesco_otro = ?,
                    tipo_documento = ?,
                    prefijo_documento = ?,
                    numero_documento = ${allowIdentityUpdate ? '?' : 'COALESCE(?, numero_documento)'},
                    telefono_principal = COALESCE(?, telefono_principal),
                    telefono_secundario = ?,
                    telefono_adicional = ?,
                    correo_electronico = ?,
                    audit_usu_id = ?,
                    audit_ip = ?,
                    audit_dep_id = ?
                 WHERE id = ?`,
                [
                    repPrimerNombre,
                    repSegundoNombre,
                    repPrimerApellido,
                    repSegundoApellido,
                    repNombres,
                    repApellidos,
                    repNacionalidad,
                    parentescoId,
                    repParentesco,
                    repParentescoOtro,
                    repTipoDoc,
                    repDocPrefijo,
                    repDoc,
                    telPrincipalFinal,
                    telSecundarioFinal,
                    telAdicionalFinal,
                    repEmail,
                    audit.audit_usu_id,
                    audit.audit_ip,
                    audit.audit_dep_id,
                    repRows[0].id
                ]
            );
        } else {
            await connection.query(
                `INSERT INTO paciente_contacto_responsable (
                    paciente_id, primer_nombre, segundo_nombre, primer_apellido, segundo_apellido, nombres, apellidos,
                    nacionalidad, parentesco_id, parentesco, parentesco_otro,
                    tipo_documento, prefijo_documento, numero_documento, telefono_principal, telefono_secundario, telefono_adicional,
                    correo_electronico, estatus, audit_usu_id, audit_ip, audit_dep_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
                [
                    finalPacienteId,
                    repPrimerNombre || 'Representante',
                    repSegundoNombre,
                    repPrimerApellido || 'Registrado',
                    repSegundoApellido,
                    repNombres || 'Representante',
                    repApellidos || 'Registrado',
                    repNacionalidad,
                    parentescoId,
                    repParentesco || 'Otro',
                    repParentescoOtro,
                    repTipoDoc,
                    repDocPrefijo,
                    repDoc,
                    telPrincipalFinal || '',
                    telSecundarioFinal,
                    telAdicionalFinal,
                    repEmail,
                    audit.audit_usu_id,
                    audit.audit_ip,
                    audit.audit_dep_id
                ]
            );
        }
    }

    return {
        paciente_id: finalPacienteId,
        numero_historia_clinica: finalHc,
        creado
    };
};

module.exports = {
    upsertPacienteYRepresentante
};

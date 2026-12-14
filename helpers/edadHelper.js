// backend/helpers/edadHelper.js

const parseFechaLocal = (fechaVal) => {
    if (!fechaVal) return null;
    if (fechaVal instanceof Date) {
        if (isNaN(fechaVal.getTime())) return null;
        return new Date(fechaVal.getFullYear(), fechaVal.getMonth(), fechaVal.getDate());
    }
    const s = String(fechaVal).trim();
    const match = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
        return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    }
    const d = new Date(s);
    if (isNaN(d.getTime())) return null;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
};

/**
 * Calcula la edad desglosada y aplica la regla condicional:
 * - Si anios >= 1: solo años y meses (ej. "18 AÑOS, 0 MESES", "3 AÑOS, 7 MESES")
 * - Si anios < 1 y meses >= 1: meses y días (o solo meses si dias === 0)
 * - Si anios === 0 y meses === 0: solo días
 */
const calcularEdadDesglosada = (fechaNacimiento, fechaReferencia = null) => {
    const nacimiento = parseFechaLocal(fechaNacimiento);
    if (!nacimiento) return null;

    const ref = fechaReferencia ? parseFechaLocal(fechaReferencia) : new Date();
    if (!ref) return null;
    const hoy = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
    if (nacimiento > hoy) return null;

    let anos = hoy.getFullYear() - nacimiento.getFullYear();
    let meses = hoy.getMonth() - nacimiento.getMonth();
    let dias = hoy.getDate() - nacimiento.getDate();

    if (dias < 0) {
        meses--;
        const mesAnterior = new Date(hoy.getFullYear(), hoy.getMonth(), 0);
        dias += mesAnterior.getDate();
    }
    if (meses < 0) {
        anos--;
        meses += 12;
    }

    let texto = '';
    let cadena = '';
    if (anos >= 1) {
        texto = `${anos} ${anos === 1 ? 'AÑO' : 'AÑOS'}, ${meses} ${meses === 1 ? 'MES' : 'MESES'}`;
        cadena = `${anos} a, ${meses} m`;
    } else if (meses >= 1) {
        texto = dias > 0
            ? `${meses} ${meses === 1 ? 'MES' : 'MESES'}, ${dias} ${dias === 1 ? 'DÍA' : 'DÍAS'}`
            : `${meses} ${meses === 1 ? 'MES' : 'MESES'}`;
        cadena = dias > 0 ? `${meses} m, ${dias} d` : `${meses} m`;
    } else {
        const dSafe = Math.max(0, dias);
        texto = `${dSafe} ${dSafe === 1 ? 'DÍA' : 'DÍAS'}`;
        cadena = `${dSafe} d`;
    }

    return {
        anos,
        meses,
        dias: Math.max(0, dias),
        cadena,
        texto
    };
};

const formatearEdadCondicional = ({ fecha_nacimiento, edad_informada, unidad_edad_informada, paciente_edad_referencia } = {}, fechaReferencia = null) => {
    const calc = calcularEdadDesglosada(fecha_nacimiento, fechaReferencia);
    if (calc) return calc.texto;
    if (edad_informada !== undefined && edad_informada !== null && String(edad_informada).trim() !== '') {
        return `${edad_informada} ${String(unidad_edad_informada || 'AÑOS').trim().toUpperCase()}`;
    }
    if (paciente_edad_referencia && String(paciente_edad_referencia).trim() !== '') {
        // Si viene una cadena antigua con "X AÑOS, Y MESES, Z DÍAS", quitar los días si años >= 1
        const s = String(paciente_edad_referencia).trim().toUpperCase();
        const m = s.match(/^(\d+)\s*AÑOS?,\s*(\d+)\s*MES(?:ES)?(?:,\s*\d+\s*D[IÍ]AS?)?$/i);
        if (m && Number(m[1]) >= 1) {
            const a = Number(m[1]);
            const mo = Number(m[2]);
            return `${a} ${a === 1 ? 'AÑO' : 'AÑOS'}, ${mo} ${mo === 1 ? 'MES' : 'MESES'}`;
        }
        return s;
    }
    return '';
};

module.exports = {
    calcularEdadDesglosada,
    formatearEdadCondicional
};

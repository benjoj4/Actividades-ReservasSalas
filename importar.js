require('dotenv').config();
const XLSX = require('xlsx');
const mysql = require('mysql2');

// Conexión a tu base de datos
const db = mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    socketPath: process.env.DB_SOCKET_PATH,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'Actividades'
});

// 1. Cargar el archivo Excel
// Asegúrate de que el nombre sea exactamente este en tu carpeta
const nombreArchivo = 'Pauta_de_Actividades.xlsx';

try {
    const workbook = XLSX.readFile(nombreArchivo);
    const sheetName = workbook.SheetNames[0]; 
    const datos = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName]);

    console.log(`--- Se encontraron ${datos.length} filas para procesar ---`);

    datos.forEach((row, index) => {
        // Extraemos y validamos que la actividad tenga nombre
        const actividad = row['Actividad'] ? String(row['Actividad']) : null;
        
        // Si no hay actividad, saltamos esta fila
        if (!actividad) {
            console.log(`⚠️ Fila ${index + 2}: saltada (actividad vacía)`);
            return;
        }

        const nombreOrg = row['Organiza/responsable'] || 'General';
        const fechaExcel = row['Fecha'] || '2026-01-01';
        const hora = row['Hora'] || 'Por confirmar';
        const lugar = row['Lugar /espacio fisico'] || 'Sede';
        const capacidadRaw = String(row['Capacidad'] || '0');
        const autoridad = row['Autoridad invitada\xa0'] || row['Autoridad invitada'] || 'No aplica';
        const recursos = row['RECURSOS ASOCIADOS (alimentación, mobiliario, servicios externos, etc)'] || '';

        // 1. Insertar Organización (o ignorar si existe)
        db.query('INSERT IGNORE INTO Organizacion_Responsable (nombre_organizacion) VALUES (?)', [nombreOrg], (err) => {
            if (err) return;

            // 2. Obtener el ID de la organización
            db.query('SELECT id_organizacion FROM Organizacion_Responsable WHERE nombre_organizacion = ?', [nombreOrg], (err, results) => {
                if (results && results.length > 0) {
                    const idOrg = results[0].id_organizacion;

                    // Limpiar capacidad: extrae solo los números (ej: "45 personas" -> 45)
                    const capacidadNum = parseInt(capacidadRaw.replace(/[^0-9]/g, '')) || 0;

                    // Validar formato de fecha simple (YYYY-MM-DD)
                    let fechaFinal = fechaExcel;
                    if (typeof fechaExcel !== 'string' || !fechaExcel.includes('-')) {
                        fechaFinal = '2026-01-01'; 
                    }

                    const sql = `INSERT INTO Actividades 
                        (fecha, hora, descripcion_actividad, capacidad, lugar_espacio, autoridad_invitada, recursos_asociados, id_organizacion) 
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
                    
                    db.query(sql, [fechaFinal, hora, actividad, capacidadNum, lugar, autoridad, recursos, idOrg], (err) => {
                        if (err) {
                            console.log(`❌ Error en fila ${index + 2} (${actividad.substring(0,20)}): ${err.message}`);
                        } else {
                            console.log(`✅ Insertado: ${actividad.substring(0,30)}...`);
                        }
                    });
                }
            });
        });
    });

} catch (error) {
    console.error("❌ No se pudo encontrar o leer el archivo Excel. Asegúrate de que el nombre sea Pauta_de_Actividades.xlsx");
}
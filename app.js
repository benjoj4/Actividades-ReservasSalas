const express = require('express');
const mysql = require('mysql2');
const session = require('express-session');
const path = require('path');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
const ExcelJS = require('exceljs'); 
const app = express();

// --- CONFIGURACIÓN DE BASE DE DATOS ---
const db = mysql.createConnection({
    host: 'localhost',
    user: 'root',
    password: 'mish', 
    database: 'Actividades'
});

db.connect((err) => {
    if (err) throw err;
    console.log('Conectado a la base de datos MySQL');
});

// --- CONFIGURACIÓN DE CORREO ---
const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: 'actividadesyjustificativosucsc@gmail.com',
        pass: 'ugma dcps rbwj boyd'
    }
});

// --- MIDDLEWARES ---
app.use(express.urlencoded({ extended: false }));
app.use(express.json());
app.use(session({
    secret: 'secret_key_ucsc',
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 3600000 } // 1 hora
}));

app.use(express.static(path.join(__dirname, 'public')));
app.set('view engine', 'ejs');

// --- MIDDLEWARE DE AUTENTICACIÓN ---
const authStep = (req, res, next) => {
    if (!req.session.loggedin) return res.redirect('/login');
    res.header('Cache-Control', 'no-cache, private, no-store, must-revalidate, max-stale=0, post-check=0, pre-check=0');
    res.header('Expires', '0');
    res.header('Pragma', 'no-cache');
    next();
};

// --- RUTAS DE ACCESO ---
app.get('/', (req, res) => res.redirect('/login'));

app.get('/login', (req, res) => {
    if (req.session.loggedin) return res.redirect('/dashboard');
    res.render('login', { 
        alert: false, alertTitle: "", alertMessage: "", alertIcon: "", showConfirmButton: true, timer: null, ruta: ""
    });
});

app.post('/auth', (req, res) => {
    const { user, pass } = req.body;
    db.query('SELECT * FROM Usuario WHERE rut = ?', [user], (err, resu) => {
        if (err) return res.status(500).send("Error interno");
        if (resu && resu.length > 0 && pass === resu[0].contrasena) {
            req.session.loggedin = true;
            req.session.rut = resu[0].rut; 
            res.redirect('/dashboard');
        } else {
            res.render('login', {
                alert: true, alertTitle: "Acceso Denegado", alertMessage: "RUT o contraseña incorrectos.", alertIcon: "error", showConfirmButton: true, timer: 3000, ruta: "login"
            });
        }
    });
});

// --- DASHBOARD ---
app.get('/dashboard', authStep, (req, res) => {
    const sql = `
        SELECT 
            a.id_actividad, a.descripcion_actividad, a.fecha, a.hora, a.hora_fin, 
            a.lugar_espacio, a.capacidad, a.autoridad_invitada, a.recursos_asociados, 
            a.rut, a.responsable, o.nombre_organizacion, u.nombre AS nombre_usuario,
            CASE 
                WHEN a.fecha = CURDATE() THEN 1
                WHEN a.fecha > CURDATE() THEN 2
                ELSE 3
            END AS prioridad
        FROM Actividades a 
        LEFT JOIN Organizacion_Responsable o ON a.id_organizacion = o.id_organizacion 
        LEFT JOIN Usuario u ON a.rut = u.rut
        ORDER BY prioridad ASC, a.fecha ASC, a.hora ASC`;

    db.query(sql, (err, resultados) => {
        if (err) return res.status(500).send("Error al cargar actividades");
        res.render('dashboard', { actividades: resultados || [], userRut: req.session.rut });
    });
});

// --- EXPORTAR EXCEL (CON NOMBRE PERSONALIZADO) ---
app.post('/exportar-excel', authStep, (req, res) => {
    const { ids, nombreArchivo } = req.body;
    const listaIds = JSON.parse(ids || "[]");

    // Limpiar el nombre del archivo de caracteres prohibidos en sistemas operativos
    const nombreLimpio = (nombreArchivo || "Reporte_Actividades")
        .replace(/[<>:"/\\|?*]/g, '') // Elimina caracteres inválidos
        .trim();

    if (listaIds.length === 0) return res.status(400).send("No hay actividades para exportar");

    const sql = `
        SELECT a.*, o.nombre_organizacion
        FROM Actividades a 
        LEFT JOIN Organizacion_Responsable o ON a.id_organizacion = o.id_organizacion 
        WHERE a.id_actividad IN (?)
        ORDER BY a.fecha ASC, a.hora ASC`;

    db.query(sql, [listaIds], async (err, resultados) => {
        if (err) return res.status(500).send("Error al obtener datos");

        try {
            const workbook = new ExcelJS.Workbook();
            const worksheet = workbook.addWorksheet('Reporte Filtrado');

            worksheet.columns = [
                { header: 'ORGANIZACIÓN', key: 'org', width: 25 },
                { header: 'RESPONSABLE', key: 'resp', width: 25 },
                { header: 'ACTIVIDAD', key: 'desc', width: 40 },
                { header: 'AUTORIDAD INVITADA', key: 'invitado', width: 25 },
                { header: 'FECHA', key: 'fecha', width: 15 },
                { header: 'H. INICIO', key: 'h_ini', width: 12 },
                { header: 'H. FIN', key: 'h_fin', width: 12 },
                { header: 'LUGAR', key: 'lugar', width: 25 },
                { header: 'CAPACIDAD', key: 'cap', width: 12 },
                { header: 'RECURSOS ASOCIADOS', key: 'rec', width: 35 }
            ];

            worksheet.getRow(1).eachCell((cell) => {
                cell.font = { bold: true, color: { argb: 'FFFFFF' } };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'D12421' } };
                cell.alignment = { vertical: 'middle', horizontal: 'center' };
            });

            resultados.forEach(act => {
                const f = new Date(act.fecha);
                const fechaStr = `${f.getUTCDate().toString().padStart(2, '0')}-${(f.getUTCMonth() + 1).toString().padStart(2, '0')}-${f.getUTCFullYear()}`;
                
                worksheet.addRow({
                    org: act.nombre_organizacion,
                    resp: act.responsable || 'No asignado',
                    desc: act.descripcion_actividad,
                    invitado: act.autoridad_invitada || 'N/A',
                    fecha: fechaStr,
                    h_ini: act.hora || 'PD',
                    h_fin: act.hora_fin || 'PD',
                    lugar: act.lugar_espacio,
                    cap: act.capacidad,
                    rec: act.recursos_asociados || 'Sin requerimientos.'
                });
            });

            worksheet.autoFilter = 'A1:J1';

            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            // SE USA EL NOMBRE LIMPIADO RECIBIDO DEL FRONTEND
            res.setHeader('Content-Disposition', `attachment; filename="${nombreLimpio}.xlsx"`);

            await workbook.xlsx.write(res);
            res.end();
        } catch (e) { 
            res.status(500).send("Error generando excel"); 
        }
    });
});

// --- CREAR ACTIVIDAD ---
app.get('/crear-actividad', authStep, (req, res) => {
    db.query('SELECT texto_popup FROM Molda_texto LIMIT 1', (err, result) => {
        if (err) return res.status(500).send("Error al obtener parámetros");
        const mensajePopup = (result.length > 0) ? result[0].texto_popup : "Bienvenido al registro.";
        res.render('crear-actividad', { mensaje: mensajePopup });
    });
});

app.post('/guardar-actividad', authStep, (req, res) => {
    const { responsable, nombre_organizacion, descripcion_actividad, fecha, hora_inicio, hora_fin, lugar_espacio, capacidad, autoridad_invitada, recursos_asociados } = req.body;
    const rut_creador = req.session.rut;

    db.query('SELECT id_organizacion FROM Organizacion_Responsable WHERE nombre_organizacion = ?', [nombre_organizacion], (err, orgRes) => {
        if (err) return res.status(500).send("Error");

        const guardarEnDB = (orgId) => {
            const sql = `INSERT INTO Actividades (descripcion_actividad, fecha, hora, hora_fin, lugar_espacio, capacidad, autoridad_invitada, recursos_asociados, rut, id_organizacion, responsable) VALUES (?,?,?,?,?,?,?,?,?,?,?)`;
            db.query(sql, [descripcion_actividad, fecha, hora_inicio, hora_fin, lugar_espacio, capacidad, autoridad_invitada, recursos_asociados, rut_creador, orgId, responsable], (err) => {
                if (err) return res.status(500).send("Error al insertar actividad");
                res.redirect('/dashboard');
            });
        };

        if (orgRes.length > 0) {
            guardarEnDB(orgRes[0].id_organizacion);
        } else {
            db.query('INSERT INTO Organizacion_Responsable (nombre_organizacion) VALUES (?)', [nombre_organizacion], (err, newOrg) => {
                if (err) return res.status(500).send("Error al crear organización");
                guardarEnDB(newOrg.insertId);
            });
        }
    });
});

// --- ACTUALIZAR ---
app.post('/actualizar', authStep, (req, res) => {
    const { 
        id_actividad, responsable, nombre_organizacion, descripcion_actividad, 
        fecha, hora, hora_fin, lugar_espacio, capacidad, 
        autoridad_invitada, recursos_asociados 
    } = req.body;

    db.query('SELECT id_organizacion FROM Organizacion_Responsable WHERE nombre_organizacion = ?', [nombre_organizacion], (err, orgRes) => {
        if (err) return res.status(500).send("Error al procesar organización");

        const ejecutarUpdate = (orgId) => {
            const sql = `UPDATE Actividades SET 
                descripcion_actividad=?, fecha=?, hora=?, hora_fin=?, 
                lugar_espacio=?, capacidad=?, autoridad_invitada=?, 
                recursos_asociados=?, responsable=?, id_organizacion=? 
                WHERE id_actividad=?`;
            
            db.query(sql, [
                descripcion_actividad, fecha, hora, hora_fin, 
                lugar_espacio, capacidad, autoridad_invitada, 
                recursos_asociados, responsable, orgId, id_actividad
            ], (err) => {
                if (err) return res.status(500).send("Error al actualizar");
                res.redirect('/dashboard');
            });
        };

        if (orgRes.length > 0) {
            ejecutarUpdate(orgRes[0].id_organizacion);
        } else {
            db.query('INSERT INTO Organizacion_Responsable (nombre_organizacion) VALUES (?)', [nombre_organizacion], (err, newOrg) => {
                if (err) return res.status(500).send("Error");
                ejecutarUpdate(newOrg.insertId);
            });
        }
    });
});

app.get('/eliminar/:id', authStep, (req, res) => {
    db.query('DELETE FROM Actividades WHERE id_actividad = ?', [req.params.id], (err) => {
        if (err) return res.status(500).send("Error al eliminar");
        res.redirect('/dashboard');
    });
});

// --- RECUPERACIÓN DE CONTRASEÑA ---
app.post('/forgot-password', (req, res) => {
    const { rut } = req.body;
    db.query('SELECT correo, nombre FROM Usuario WHERE rut = ?', [rut], (err, result) => {
        if (err || result.length === 0) return res.json({ status: 'error', message: 'RUT no encontrado' });

        const token = crypto.randomBytes(20).toString('hex');
        const expires = new Date(Date.now() + 3600000);

        db.query('UPDATE Usuario SET reset_token = ?, token_expires = ? WHERE rut = ?', [token, expires, rut], (err) => {
            const resetUrl = `http://localhost:3000/reset-password/${token}`;
            transporter.sendMail({
                from: '"Soporte UCSC" <actividadesyjustificativosucsc@gmail.com>',
                to: result[0].correo,
                subject: 'Recuperación de Contraseña',
                html: `<h3>Hola ${result[0].nombre}</h3><p>Haz clic para restablecer:</p><a href="${resetUrl}">${resetUrl}</a>`
            }, (error) => {
                if (error) return res.json({ status: 'error' });
                res.json({ status: 'success', message: 'Correo enviado' });
            });
        });
    });
});

app.get('/reset-password/:token', (req, res) => {
    db.query('SELECT * FROM Usuario WHERE reset_token = ? AND token_expires > NOW()', [req.params.token], (err, result) => {
        if (err || result.length === 0) return res.send("Enlace inválido o expirado.");
        res.render('reset-password', { token: req.params.token });
    });
});

app.post('/update-password', (req, res) => {
    const { token, newPassword } = req.body;
    db.query('UPDATE Usuario SET contrasena = ?, reset_token = NULL, token_expires = NULL WHERE reset_token = ?', [newPassword, token], (err) => {
        res.render('login', { 
            alert: true, alertTitle: "Éxito", alertMessage: "Contraseña cambiada.", alertIcon: "success", showConfirmButton: true, timer: 3000, ruta: "login" 
        });
    });
});

// --- LOGOUT ---
app.get('/logout', (req, res) => {
    req.session.destroy(() => {
        res.clearCookie('connect.sid');
        res.redirect('/login');
    });
});

// Middleware para capturar el Error 404
app.use((req, res, next) => {
    res.status(404).render('404', { 
        url: req.originalUrl 
    });
});


app.listen(3000, () => console.log(`Servidor corriendo en http://localhost:3000`));
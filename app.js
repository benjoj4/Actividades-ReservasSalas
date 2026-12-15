require('dotenv').config();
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
    host: process.env.DB_HOST || 'localhost',
    socketPath: process.env.DB_SOCKET_PATH || '/var/run/mysqld/mysqld.sock',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'Actividades'
});

let dbAvailable = false;
db.connect((err) => {
    if (err) {
        console.error('MySQL no disponible:', err.code || err.message);
        return;
    }
    dbAvailable = true;
    console.log('Conectado a la base de datos MySQL');
});

db.on('error', (err) => {
    dbAvailable = false;
    console.error('Error de conexión MySQL:', err.code || err.message);
});

// --- CONFIGURACIÓN DE CORREO ---
const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.MAIL_USER,
        pass: process.env.MAIL_PASSWORD
    }
});

// --- MIDDLEWARES ---
app.use(express.urlencoded({ extended: false }));
app.use(express.json());
app.use(session({
    secret: process.env.SESSION_SECRET || 'change-this-session-secret',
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

// --- PORTAL COMPARTIDO Y ACCESO AISLADO POR SISTEMA ---
app.get('/', (req, res) => res.redirect('/login'));

app.get('/login', (req, res) => {
    const system = req.query.system === 'salas' ? 'salas' : 'actividades';

    res.render('login', {
        system,
        loggedin: Boolean(req.session.loggedin),
        alert: false,
        alertTitle: "",
        alertMessage: "",
        alertIcon: "",
        showConfirmButton: true,
        timer: null,
        ruta: ""
    });
});

app.post('/auth', (req, res) => {
    const { user, pass, system = 'actividades' } = req.body;
    const selectedSystem = system === 'salas' ? 'salas' : 'actividades';

    db.query('SELECT * FROM Usuario WHERE rut = ?', [user], (err, resu) => {
        if (err) return res.status(500).send("Error interno");
        if (resu && resu.length > 0 && pass === resu[0].contrasena) {
            req.session.loggedin = true;
            req.session.rut = resu[0].rut;
            req.session.nombre = resu[0].nombre || resu[0].rut;
            req.session.system = selectedSystem;
            res.redirect(selectedSystem === 'salas' ? '/salas' : '/dashboard');
        } else {
            res.render('login', {
                system: selectedSystem,
                loggedin: Boolean(req.session.loggedin),
                alert: true,
                alertTitle: "Acceso Denegado",
                alertMessage: "RUT o contraseña incorrectos.",
                alertIcon: "error",
                showConfirmButton: true,
                timer: 3000,
                ruta: `login?system=${selectedSystem}`
            });
        }
    });
});

app.get('/portal', authStep, (req, res) => {
    res.render('login', {
        system: req.session.system || 'actividades',
        loggedin: true,
        alert: false,
        alertTitle: "",
        alertMessage: "",
        alertIcon: "",
        showConfirmButton: true,
        timer: null,
        ruta: ""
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
        res.render('dashboard', {
            actividades: resultados || [],
            userRut: req.session.rut,
            userName: req.session.nombre || req.session.rut || 'Usuario'
        });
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

    actividadValidarHorario(fecha, hora_inicio, hora_fin, lugar_espacio, null, (conflictErr, conflicto) => {
        if (conflictErr) return res.status(500).send('Error al verificar disponibilidad');
        if (conflicto) {
            const mensaje = conflicto.message || `El lugar ${lugar_espacio} ya está ocupado de ${conflicto.hora} a ${conflicto.hora_fin || 'fin del día'} por ${conflicto.descripcion_actividad}.`;
            return res.status(409).render('crear-actividad', { mensaje: '', error: mensaje });
        }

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
});

// --- ACTUALIZAR ---
app.post('/actualizar', authStep, (req, res) => {
    const {
        id_actividad, responsable, nombre_organizacion, descripcion_actividad,
        fecha, hora, hora_fin, lugar_espacio, capacidad,
        autoridad_invitada, recursos_asociados
    } = req.body;

    actividadValidarHorario(fecha, hora, hora_fin, lugar_espacio, id_actividad, (conflictErr, conflicto) => {
        if (conflictErr) return res.status(500).send('Error al verificar disponibilidad');
        if (conflicto) {
            const mensaje = conflicto.message || `El lugar ${lugar_espacio} ya está ocupado de ${conflicto.hora} a ${conflicto.hora_fin || 'fin del día'} por ${conflicto.descripcion_actividad}.`;
            return res.status(409).send(mensaje);
        }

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

// --- MÓDULO AISLADO: RESERVA DE SALAS UCSC ---
app.get(['/salas', '/salas/calendario'], authStep, (req, res) => {
    res.render('salas/index', {
        userName: req.session.nombre || req.session.rut || 'Usuario',
        userRut: req.session.rut
    });
});

// --- API EXCLUSIVA: RESERVA DE SALAS ---
function salaReservasObtenerRol(rut, sesion, callback) {
    if (sesion && ['DOCENTE', 'REVISOR', 'SOPORTE_ADMIN'].includes(sesion.salasRole)) {
        return callback(sesion.salasRole);
    }

    db.query(`SELECT rol FROM SalaReservas_Roles WHERE rut = ?
              ORDER BY FIELD(rol,'SOPORTE_ADMIN','REVISOR','DOCENTE') LIMIT 1`, [rut], (err, rows) => {
        if (err) return callback('DOCENTE');
        callback(rows && rows[0] ? rows[0].rol : 'DOCENTE');
    });
}

app.get('/api/salas/datos', authStep, (req, res) => {
    const sqlRooms = `SELECT codigo AS code, nombre AS name, edificio AS building, capacidad AS capacity, estado AS status FROM SalaReservas_Salas ORDER BY codigo`;
    const sqlReservations = `
        SELECT s.external_id AS id, s.fecha, s.hora_inicio AS start, s.hora_fin AS end,
               s.sala_codigo AS room, s.titulo AS title, s.tipo AS type, s.estado AS status,
               s.solicitante_nombre AS requester, s.unidad AS unit, s.capacidad AS capacity,
               s.equipamiento AS equipment, s.notas AS notes,
               s.aprobado_una_vez AS approvedOnce,
               (s.solicitante_rut = ?) AS own
        FROM SalaReservas_Solicitudes s
        ORDER BY s.created_at DESC`;

    db.query(sqlRooms, (errRooms, rooms) => {
        if (errRooms) return res.status(500).json({ error: 'No se pudieron cargar las salas' });
        db.query(sqlReservations, [req.session.rut], (errReservations, reservations) => {
            if (errReservations) return res.status(500).json({ error: 'No se pudieron cargar las reservas' });

            const formatted = (reservations || []).map(r => ({
                ...r,
                own: Boolean(r.own),
                approvedOnce: Boolean(r.aprobadoUnaVez),
                date: r.fecha instanceof Date ? r.fecha.toISOString().slice(0, 10) : String(r.fecha).slice(0, 10),
                start: String(r.start).slice(0, 5),
                end: String(r.end).slice(0, 5),
                history: ['Registro obtenido desde MySQL']
            }));

            salaReservasObtenerRol(req.session.rut, req.session, role => {
                db.query(`SELECT rol FROM SalaReservas_Roles WHERE rut = ?
                          ORDER BY FIELD(rol,'SOPORTE_ADMIN','REVISOR','DOCENTE') LIMIT 1`, [req.session.rut], (roleErr, roleRows) => {
                    const realRole = roleRows && roleRows[0] ? roleRows[0].rol : 'DOCENTE';
                    res.json({ rooms: rooms || [], reservations: formatted, role, realRole, canSwitchProfiles: realRole === 'SOPORTE_ADMIN' });
                });
            });
        });
    });
});

app.post('/api/salas/rol', authStep, (req, res) => {
    const role = req.body.role;
    if (!['DOCENTE', 'REVISOR', 'SOPORTE_ADMIN'].includes(role)) {
        return res.status(400).json({ error: 'Perfil no válido' });
    }

    db.query(`SELECT rol FROM SalaReservas_Roles WHERE rut = ?
              ORDER BY FIELD(rol,'SOPORTE_ADMIN','REVISOR','DOCENTE') LIMIT 1`, [req.session.rut], (err, rows) => {
        const realRole = rows && rows[0] ? rows[0].rol : 'DOCENTE';
        if (realRole !== 'SOPORTE_ADMIN') {
            req.session.salasRole = realRole;
            return res.status(403).json({ error: 'Solo soporte puede cambiar de perfil', role: realRole });
        }
        req.session.salasRole = role;
        res.json({ role, canSwitchProfiles: true });
    });
});

app.post('/api/salas/reservas', authStep, (req, res) => {
    const { date, room, start, end, title, type, capacity, equipment, notes } = req.body;
    if (!date || !room || !start || !end || !title) return res.status(400).json({ error: 'Datos incompletos' });

    const minutes = value => { const [h, m] = value.split(':').map(Number); return h * 60 + m; };
    if (minutes(end) <= minutes(start)) return res.status(400).json({ error: 'Horario inválido' });

    db.query(`SELECT codigo, capacidad, estado FROM SalaReservas_Salas WHERE codigo = ?`, [room], (err, rooms) => {
        if (err || !rooms.length) return res.status(400).json({ error: 'Sala no encontrada' });

        const conflictSql = `
            SELECT external_id, titulo
            FROM SalaReservas_Solicitudes
            WHERE sala_codigo = ? AND fecha = ?
              AND estado IN ('APPROVED','PROGRESS','PENDING','CONFLICT')
              AND hora_inicio < ? AND hora_fin > ?`;

        db.query(conflictSql, [room, date, end, start], (conflictErr, conflicts) => {
            if (conflictErr) return res.status(500).json({ error: 'No se pudo verificar disponibilidad' });

            salaReservasObtenerRol(req.session.rut, req.session, role => {
                const status = conflicts.length ? 'CONFLICT' : (role === 'DOCENTE' ? 'PENDING' : 'APPROVED');
                const code = 'SOL-LOCAL-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);

                db.query(`INSERT INTO SalaReservas_Solicitudes
                    (external_id,sala_codigo,fecha,hora_inicio,hora_fin,titulo,tipo,estado,
                     solicitante_rut,solicitante_nombre,unidad,capacidad,equipamiento,notas,creado_por_rut)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                    [code, room, date, start, end, title, type || 'Clase Regular', status,
                     req.session.rut, req.session.nombre || req.session.rut,
                     'Sede Chillán', Number(capacity) || rooms[0].capacidad,
                     equipment || 'Estándar', notes || 'Sin observaciones.', req.session.rut],
                    (insertErr, result) => {
                        if (insertErr) return res.status(500).json({ error: 'No se pudo crear la reserva' });
                        db.query(`INSERT INTO SalaReservas_Historial
                                  (solicitud_id,estado,detalle,actor_rut,actor_nombre)
                                  VALUES (?,?,?,?,?)`,
                            [result.insertId, status, 'Creada desde Reserva de Salas', req.session.rut, req.session.nombre || req.session.rut]);
                        res.status(201).json({ id: code, status });
                    });
            });
        });
    });
});

app.patch('/api/salas/reservas/:id/estado', authStep, (req, res) => {
    const { status } = req.body;
    if (!['APPROVED', 'REJECTED', 'PENDING'].includes(status)) return res.status(400).json({ error: 'Estado inválido' });

    salaReservasObtenerRol(req.session.rut, req.session, role => {
        if (role === 'DOCENTE') return res.status(403).json({ error: 'No tienes permisos para moderar' });

        db.query(`SELECT * FROM SalaReservas_Solicitudes WHERE external_id = ?`, [req.params.id], (err, rows) => {
            if (err || !rows.length) return res.status(404).json({ error: 'Reserva no encontrada' });
            const r = rows[0];

            if (role === 'REVISOR' && !['PENDING', 'CONFLICT'].includes(r.estado)) {
                return res.status(403).json({ error: 'Esta solicitud ya fue resuelta' });
            }

            if (status === 'APPROVED') {
                if (r.aprobado_una_vez || r.estado === 'APPROVED') {
                    return res.status(409).json({ error: 'La reserva ya fue aprobada una vez' });
                }

                db.query(`SELECT id FROM SalaReservas_Solicitudes
                          WHERE sala_codigo = ? AND fecha = ? AND estado IN ('APPROVED','PROGRESS')
                            AND external_id <> ? AND hora_inicio < ? AND hora_fin > ?`,
                    [r.sala_codigo, r.fecha, r.external_id, r.hora_fin, r.hora_inicio],
                    (conflictErr, conflicts) => {
                        if (conflictErr) return res.status(500).json({ error: 'Error al verificar conflicto' });
                        if (conflicts.length) return res.status(409).json({ error: 'Existe conflicto horario' });
                        resolverEstadoReserva(r, status, role, req.session, res);
                    });
                return;
            }

            resolverEstadoReserva(r, status, role, req.session, res);
        });
    });
});

function resolverEstadoReserva(reserva, nuevoEstado, rol, sesion, res) {
    db.query(`UPDATE SalaReservas_Solicitudes
              SET estado = ?, aprobado_una_vez = aprobado_una_vez OR ?
              WHERE id = ?`,
        [nuevoEstado, nuevoEstado === 'APPROVED', reserva.id], err => {
            if (err) return res.status(500).json({ error: 'No se pudo actualizar la reserva' });
            db.query(`INSERT INTO SalaReservas_Historial
                      (solicitud_id,estado,detalle,actor_rut,actor_nombre)
                      VALUES (?,?,?,?,?)`,
                [reserva.id, nuevoEstado, 'Resuelto por ' + rol, sesion.rut, sesion.nombre || sesion.rut]);
            res.json({ id: reserva.external_id, status: nuevoEstado });
        });
}

app.delete('/api/salas/reservas/:id', authStep, (req, res) => {
    db.query(`DELETE FROM SalaReservas_Solicitudes
              WHERE external_id = ? AND solicitante_rut = ?`,
        [req.params.id, req.session.rut], (err, result) => {
            if (err) return res.status(500).json({ error: 'No se pudo cancelar la reserva' });
            if (!result.affectedRows) return res.status(403).json({ error: 'Solo el solicitante puede cancelar' });
            res.json({ ok: true });
        });
});

// --- VALIDACIÓN DE CONFLICTOS: SOLO ACTIVIDADES ---
function actividadValidarHorario(fecha, horaInicio, horaFin, lugar, excluirId, callback) {
    if (!fecha || !horaInicio || !horaFin || !lugar) {
        return callback(null, { message: 'Datos incompletos' });
    }

    const horaValida = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!horaValida.test(horaInicio) || !horaValida.test(horaFin) || horaFin <= horaInicio) {
        return callback(null, { message: 'Horario inválido' });
    }

    if (lugar === 'Salida a terreno') {
        return callback(null, null);
    }

    const params = [fecha, lugar, horaFin, horaInicio];
    let sql = `
        SELECT a.id_actividad, a.descripcion_actividad, a.hora, a.hora_fin,
               o.nombre_organizacion
        FROM Actividades a
        LEFT JOIN Organizacion_Responsable o ON a.id_organizacion = o.id_organizacion
        WHERE DATE(a.fecha) = ?
          AND a.lugar_espacio = ?
          AND a.hora < ?
          AND a.hora_fin > ?`;

    if (excluirId) {
        sql += ' AND a.id_actividad <> ?';
        params.push(excluirId);
    }

    sql += ' ORDER BY a.hora LIMIT 1';

    db.query(sql, params, (err, rows) => {
        if (err) return callback(err);
        callback(null, rows && rows.length ? rows[0] : null);
    });
}

// --- CREAR ACTIVIDAD ---
app.get('/api/verificar-conflicto', authStep, (req, res) => {
    const { fecha, hora_inicio, hora_fin, lugar, excluirId } = req.query;

    actividadValidarHorario(fecha, hora_inicio, hora_fin, lugar, excluirId, (err, conflicto) => {
        if (err) return res.status(500).json({ error: 'No se pudo verificar el conflicto' });
        if (conflicto && conflicto.message) {
            return res.status(400).json({ error: conflicto.message, conflicto: null });
        }
        res.json({ conflicto: conflicto || null });
    });
});

app.get('/api/salas/usuarios', authStep, (req, res) => {
    db.query(`SELECT rol FROM SalaReservas_Roles WHERE rut = ?
              ORDER BY FIELD(rol,'SOPORTE_ADMIN','REVISOR','DOCENTE') LIMIT 1`, [req.session.rut], (err, rows) => {
        const realRole = rows && rows[0] ? rows[0].rol : 'DOCENTE';
        if (realRole !== 'SOPORTE_ADMIN') return res.status(403).json({ error: 'Solo soporte puede gestionar usuarios' });

        db.query(`SELECT u.rut, u.nombre, u.correo, u.tipo,
                         (SELECT rol FROM SalaReservas_Roles r WHERE r.rut = u.rut
                          ORDER BY FIELD(r.rol,'SOPORTE_ADMIN','REVISOR','DOCENTE') LIMIT 1) AS rol
                  FROM Usuario u
                  ORDER BY u.nombre, u.rut`, (listErr, users) => {
            if (listErr) return res.status(500).json({ error: 'No se pudieron cargar los usuarios' });
            res.json({ users: users || [] });
        });
    });
});

app.post('/api/salas/usuarios', authStep, (req, res) => {
    const rut = String(req.body.rut || '').replace(/[^0-9kK]/g, '').slice(0, 12);
    const nombre = String(req.body.nombre || '').trim().slice(0, 50);
    const contrasena = String(req.body.contrasena || '').trim().slice(0, 12);
    const correo = String(req.body.correo || '').trim().slice(0, 100);
    const role = req.body.role;

    if (!rut || !nombre) return res.status(400).json({ error: 'RUT y nombre son obligatorios' });
    if (!/^[0-9]{1,11}[0-9kK]?$/.test(rut) || !['DOCENTE', 'REVISOR', 'SOPORTE_ADMIN'].includes(role)) {
        return res.status(400).json({ error: 'RUT o rol no válido' });
    }

    db.query(`SELECT rol FROM SalaReservas_Roles WHERE rut = ?
              ORDER BY FIELD(rol,'SOPORTE_ADMIN','REVISOR','DOCENTE') LIMIT 1`, [req.session.rut], (err, rows) => {
        const realRole = rows && rows[0] ? rows[0].rol : 'DOCENTE';
        if (realRole !== 'SOPORTE_ADMIN') return res.status(403).json({ error: 'Solo soporte puede gestionar usuarios' });

        db.beginTransaction(transactionErr => {
            if (transactionErr) return res.status(500).json({ error: 'No se pudo iniciar la operación' });

            db.query('SELECT rut FROM Usuario WHERE rut = ?', [rut], (existsErr, existing) => {
                if (existsErr) return db.rollback(() => res.status(500).json({ error: 'No se pudo verificar el usuario' }));
                if (!existing.length && !contrasena) {
                    return db.rollback(() => res.status(400).json({ error: 'La contraseña es obligatoria para usuarios nuevos' }));
                }

                const saveSql = existing.length && !contrasena
                    ? `UPDATE Usuario SET nombre=?, correo=?, tipo='A' WHERE rut=?`
                    : `INSERT INTO Usuario (rut, contrasena, nombre, correo, tipo)
                       VALUES (?, ?, ?, ?, 'A')
                       ON DUPLICATE KEY UPDATE contrasena=VALUES(contrasena), nombre=VALUES(nombre), correo=VALUES(correo)`;
                const saveParams = existing.length && !contrasena
                    ? [nombre, correo || null, rut]
                    : [rut, contrasena, nombre, correo || null];

                db.query(saveSql, saveParams, userErr => {
                    if (userErr) return db.rollback(() => res.status(500).json({ error: 'No se pudo guardar el usuario' }));

                    db.query('DELETE FROM SalaReservas_Roles WHERE rut = ?', [rut], deleteErr => {
                        if (deleteErr) return db.rollback(() => res.status(500).json({ error: 'No se pudo actualizar el rol' }));

                        db.query('INSERT INTO SalaReservas_Roles (rut, rol) VALUES (?, ?)', [rut, role], roleErr => {
                            if (roleErr) return db.rollback(() => res.status(500).json({ error: 'No se pudo asignar el rol' }));
                            db.commit(commitErr => {
                                if (commitErr) return db.rollback(() => res.status(500).json({ error: 'No se pudo confirmar el usuario' }));
                                res.status(201).json({ ok: true, rut, role });
                            });
                        });
                    });
                });
            });
        });
    });
});

app.post('/api/salas/salas', authStep, (req, res) => {
    const rooms = Array.isArray(req.body) ? req.body : (req.body.rooms || []);
    if (!rooms.length) return res.status(400).json({ error: 'Datos de salas incompletos' });

    db.query(`SELECT rol FROM SalaReservas_Roles WHERE rut = ?
              ORDER BY FIELD(rol,'SOPORTE_ADMIN','REVISOR','DOCENTE') LIMIT 1`, [req.session.rut], (err, rows) => {
        const realRole = rows && rows[0] ? rows[0].rol : 'DOCENTE';
        if (realRole !== 'SOPORTE_ADMIN') return res.status(403).json({ error: 'Solo soporte puede cambiar estados de sala' });

        let pending = rooms.length;
        let failed = false;
        rooms.forEach(room => {
            if (failed) return;
            const status = room.status === 'MAINTENANCE' ? 'MAINTENANCE' : 'AVAILABLE';
            db.query('UPDATE SalaReservas_Salas SET estado = ? WHERE codigo = ?', [status, room.code], updateErr => {
                pending--;
                if (updateErr) failed = true;
                if (pending === 0) {
                    if (failed) return res.status(500).json({ error: 'No se pudo actualizar alguna sala' });
                    res.json({ ok: true });
                }
            });
        });
    });
});

// Middleware para capturar el Error 404
app.use((req, res, next) => {
    res.status(404).render('404', { url: req.originalUrl });
});

app.listen(3000, () => console.log(`Servidor corriendo en http://localhost:3000`));
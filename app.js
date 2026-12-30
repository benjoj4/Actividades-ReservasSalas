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
const db = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    socketPath: process.env.DB_SOCKET_PATH || '/var/run/mysqld/mysqld.sock',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'Actividades',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

db.getConnection((err, connection) => {
    if (err) {
        console.error('MySQL no disponible:', err.code || err.message);
        return;
    }
    connection.release();
    console.log('Conectado a la base de datos MySQL');
});

db.on('error', (err) => {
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

const REVIEWER_RUTS = new Set(
    (process.env.SALA_REVISOR_RUTS || '16145668,19071950,12186068')
        .split(',')
        .map(rut => rut.replace(/[^0-9kK]/g, '').toUpperCase())
        .filter(Boolean)
);

function salaUsuarioEsRevisor(rut) {
    return REVIEWER_RUTS.has(String(rut || '').replace(/[^0-9kK]/g, '').toUpperCase());
}

function salaReservasObtenerRol(rut, sesion, callback) {
    if (salaUsuarioEsRevisor(rut)) return callback('REVISOR');
    db.query(`SELECT 1 FROM SalaReservas_Roles WHERE rut = ? AND rol = 'SOPORTE_ADMIN' LIMIT 1`, [rut], (err, rows) => {
        callback(!err && rows && rows.length ? 'SOPORTE_ADMIN' : 'DOCENTE');
    });
}

function salaRolEscritura(rut, sesion, callback) {
    salaReservasObtenerRol(rut, sesion, role => callback(role === 'REVISOR' || role === 'SOPORTE_ADMIN', role));
}

const salaPermitirRoles = (...allowedRoles) => (req, res, next) => {
    salaReservasObtenerRol(req.session.rut, req.session, role => {
        if (!allowedRoles.includes(role)) return res.status(403).json({ error: 'Tu perfil es de solo lectura.' });
        req.salasRole = role;
        next();
    });
};

const salaSoloSoporte = salaPermitirRoles('SOPORTE_ADMIN');
const salaEscritura = salaPermitirRoles('REVISOR', 'SOPORTE_ADMIN');
const salaPuedeSolicitar = salaPermitirRoles('DOCENTE', 'REVISOR', 'SOPORTE_ADMIN');

function normalizarUbicacionSala(value) {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function actividadCoincideSala(lugar, sala) {
    const place = normalizarUbicacionSala(lugar);
    if (!place || !sala) return false;
    const code = String(sala.codigo || sala.code || '');
    const name = String(sala.nombre || sala.name || '');
    const suffix = code.replace(/^CH-/i, '');
    const aliases = [code, suffix, name, name.replace(/^sala\s*/i, '')];
    if (code === 'CH-200') aliases.push('CH-AUD', 'Auditorio');
    if (code === 'CH-110') aliases.push('CH-LA1', 'Laboratorio Comp 1', 'Laboratorio 1');
    if (code === 'CH-111') aliases.push('CH-LA2', 'Laboratorio Comp', 'Laboratorio Comp 2');
    if (code === 'CH-213') aliases.push('CH-108', '108', 'Sala 108');
    const normalizedAliases = aliases.map(normalizarUbicacionSala).filter(Boolean);
    if (normalizedAliases.includes(place)) return true;
    const nameTokens = name.match(/\d{3}/g) || [];
    const roomTokens = new Set([normalizarUbicacionSala(suffix), ...nameTokens.map(normalizarUbicacionSala)]);
    const placeTokens = place.match(/\d{3}/g) || [];
    if (placeTokens.some(token => roomTokens.has(normalizarUbicacionSala(token)))) return true;
    return false;
}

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
    salaReservasObtenerRol(req.session.rut, req.session, role => {
        res.render('salas/index', {
            userName: req.session.nombre || req.session.rut || 'Usuario',
            userRut: req.session.rut,
            userRole: role,
            canManageReservations: role === 'DOCENTE' || role === 'REVISOR' || role === 'SOPORTE_ADMIN'
        });
    });
});

// --- API EXCLUSIVA: RESERVA DE SALAS ---

function conTransaccionJson(res, callback) {
    db.getConnection((connectionErr, connection) => {
        if (connectionErr) return res.status(500).json({ error: 'No se pudo obtener conexión de base de datos.' });
        connection.beginTransaction(transactionErr => {
            if (transactionErr) {
                connection.release();
                return res.status(500).json({ error: 'No se pudo iniciar la operación.' });
            }
            const rollback = (status, payload) => connection.rollback(() => {
                connection.release();
                if (!res.headersSent) res.status(status).json(payload);
            });
            const commit = (payload, status = 200) => connection.commit(commitErr => {
                if (commitErr) return connection.rollback(() => {
                    connection.release();
                    if (!res.headersSent) res.status(500).json({ error: 'No se pudo confirmar la operación.' });
                });
                connection.release();
                if (!res.headersSent) res.status(status).json(payload);
            });
            callback(connection, rollback, commit);
        });
    });
}

app.get('/api/salas/datos', authStep, (req, res) => {
    const sqlRooms = `SELECT s.codigo AS code, COALESCE(c.nombre_display, s.nombre) AS name,
                             s.edificio AS building, s.capacidad AS capacity, s.estado AS status
                      FROM SalaReservas_Salas s
                      LEFT JOIN SalaReservas_ConfiguracionSalas c ON c.codigo = s.codigo
                      ORDER BY s.codigo`;
    const sqlReservations = `
        SELECT s.external_id AS id, s.fecha, s.hora_inicio AS start, s.hora_fin AS end,
               s.sala_codigo AS room, s.titulo AS title, s.tipo AS type, s.estado AS status,
               s.solicitante_nombre AS requester, s.unidad AS unit, s.capacidad AS capacity,
               s.equipamiento AS equipment, s.notas AS notes,
               s.aprobado_una_vez AS approvedOnce,
               s.recurrence_group_id AS recurrenceGroupId,
               s.recurrence_frequency AS recurrenceFrequency,
               s.recurrence_end_date AS recurrenceEndDate,
               (s.solicitante_rut = ?) AS own
        FROM SalaReservas_Solicitudes s
        ORDER BY s.created_at DESC`;

    db.query(sqlRooms, (errRooms, rooms) => {
        if (errRooms) return res.status(500).json({ error: 'No se pudieron cargar las salas' });
        db.query(sqlReservations, [req.session.rut], (errReservations, reservations) => {
            if (errReservations) return res.status(500).json({ error: 'No se pudieron cargar las reservas' });

            const roomNames = new Map((rooms || []).map(room => [room.code, room.name]));
            const formatted = (reservations || []).map(r => ({
                source: 'ROOM_RESERVATION',
                sourceLabel: 'Sistema de Reservas de Salas',
                ...r,
                roomName: roomNames.get(r.room) || r.room,
                own: Boolean(r.own),
                approvedOnce: Boolean(r.approvedOnce),
                date: r.fecha instanceof Date ? r.fecha.toISOString().slice(0, 10) : String(r.fecha).slice(0, 10),
                recurrenceEndDate: r.recurrenceEndDate
                    ? (r.recurrenceEndDate instanceof Date ? r.recurrenceEndDate.toISOString().slice(0, 10) : String(r.recurrenceEndDate).slice(0, 10))
                    : null,
                start: String(r.start).slice(0, 5),
                end: String(r.end).slice(0, 5),
                history: ['Registro obtenido desde MySQL']
            }));

            const activitySql = `SELECT a.id_actividad, a.fecha, a.hora AS start, a.hora_fin AS end,
                                        a.lugar_espacio AS place, a.descripcion_actividad AS title,
                                        a.responsable, a.autoridad_invitada, a.recursos_asociados,
                                        o.nombre_organizacion AS organization, u.nombre AS requester
                                 FROM Actividades a
                                 LEFT JOIN Organizacion_Responsable o ON o.id_organizacion = a.id_organizacion
                                 LEFT JOIN Usuario u ON u.rut = a.rut
                                 ORDER BY a.fecha, a.hora`;
            db.query(activitySql, (activityErr, activityRows) => {
                if (activityErr) return res.status(500).json({ error: 'No se pudieron cargar las actividades compartidas.' });
                const activities = [];
                (activityRows || []).forEach(activity => {
                    const date = activity.fecha instanceof Date ? activity.fecha.toISOString().slice(0, 10) : String(activity.fecha).slice(0, 10);
                    const start = String(activity.start || '').slice(0, 5);
                    const end = String(activity.end || '').slice(0, 5);
                    const matchedRooms = (rooms || []).filter(room => actividadCoincideSala(activity.place, { codigo: room.code, nombre: room.name }));
                    const destinations = matchedRooms.length ? matchedRooms : [{ code: 'OTHER', name: activity.place || 'Ubicación no especificada' }];
                    destinations.forEach(room => activities.push({
                        id: `ACT-${activity.id_actividad}-${room.code}`,
                        activityId: activity.id_actividad,
                        source: 'ACTIVITY',
                        sourceLabel: 'Sistema de Actividades',
                        date,
                        start,
                        end: end || '23:59',
                        room: room.code,
                        roomName: room.name,
                        roomCodes: matchedRooms.map(item => item.code),
                        title: activity.title || 'Actividad sin título',
                        type: 'ACTIVITY',
                        status: 'APPROVED',
                        requester: activity.requester || activity.responsable || 'No informado',
                        responsible: activity.responsable || 'No asignado',
                        organization: activity.organization || 'Sin organización',
                        place: activity.place || 'Ubicación no especificada',
                        authority: activity.autoridad_invitada || '',
                        resources: activity.recursos_asociados || '',
                        own: false,
                        history: []
                    }));
                });
                salaReservasObtenerRol(req.session.rut, req.session, role => {
                    res.json({ rooms: rooms || [], reservations: formatted, activities, role, realRole: role, canSwitchProfiles: false });
                });
            });
        });
    });
});

app.get('/api/salas/notificaciones', authStep, (req, res) => {
    salaReservasObtenerRol(req.session.rut, req.session, role => {
        const afterId = Math.max(0, Number.parseInt(req.query.afterId, 10) || 0);
        db.query(`SELECT COALESCE(MAX(id),0) AS latestId FROM SalaReservas_Historial`, (maxErr, maxRows) => {
            if (maxErr) return res.status(500).json({ error: 'No se pudieron consultar las notificaciones.' });
            const latestId = Number(maxRows[0].latestId) || 0;
            let scopeSql = '';
            const params = [];
            if (role === 'DOCENTE') {
                scopeSql = 's.solicitante_rut = ? AND h.actor_rut <> ?';
                params.push(req.session.rut, req.session.rut);
            } else {
                scopeSql = 'h.actor_rut <> ?';
                params.push(req.session.rut);
            }
            let recentSql;
            if (req.query.afterId === undefined) {
                recentSql = `SELECT h.id AS notificationId, h.solicitud_id AS requestId,
                                    s.external_id AS reservationId, s.titulo AS title,
                                    s.sala_codigo AS room,
                                    (SELECT COALESCE(c.nombre_display,rr.nombre) FROM SalaReservas_Salas rr
                                     LEFT JOIN SalaReservas_ConfiguracionSalas c ON c.codigo=rr.codigo
                                     WHERE rr.codigo=s.sala_codigo) AS roomName,
                                    s.fecha AS date,
                                    s.hora_inicio AS start, s.hora_fin AS end,
                                    h.estado AS status, s.solicitante_nombre AS requester,
                                    h.detalle AS detail, h.actor_nombre AS actor,
                                    h.created_at AS createdAt
                             FROM SalaReservas_Historial h
                             JOIN SalaReservas_Solicitudes s ON s.id=h.solicitud_id
                             WHERE ${scopeSql}
                             ORDER BY h.id DESC LIMIT 20`;
            } else {
                recentSql = `SELECT h.id AS notificationId, h.solicitud_id AS requestId,
                                    s.external_id AS reservationId, s.titulo AS title,
                                    s.sala_codigo AS room,
                                    (SELECT COALESCE(c.nombre_display,rr.nombre) FROM SalaReservas_Salas rr
                                     LEFT JOIN SalaReservas_ConfiguracionSalas c ON c.codigo=rr.codigo
                                     WHERE rr.codigo=s.sala_codigo) AS roomName,
                                    s.fecha AS date,
                                    s.hora_inicio AS start, s.hora_fin AS end,
                                    h.estado AS status, s.solicitante_nombre AS requester,
                                    h.detalle AS detail, h.actor_nombre AS actor,
                                    h.created_at AS createdAt
                             FROM SalaReservas_Historial h
                             JOIN SalaReservas_Solicitudes s ON s.id=h.solicitud_id
                             WHERE h.id > ? AND ${scopeSql}
                             ORDER BY h.id ASC LIMIT 50`;
                params.unshift(afterId);
            }
            db.query(recentSql, params, (eventsErr, rows) => {
                if (eventsErr) return res.status(500).json({ error: 'No se pudieron cargar las notificaciones.' });
                const notifications = (rows || []).map(item => ({
                    ...item,
                    notificationId: Number(item.notificationId),
                    date: item.date instanceof Date ? item.date.toISOString().slice(0, 10) : String(item.date).slice(0, 10),
                    start: String(item.start).slice(0, 5),
                    end: String(item.end).slice(0, 5),
                    createdAt: item.createdAt instanceof Date ? item.createdAt.toISOString() : item.createdAt
                }));
                const nextId = req.query.afterId !== undefined && notifications.length === 50
                    ? notifications[notifications.length - 1].notificationId
                    : latestId;
                res.json({ role, latestId: nextId, notifications });
            });
        });
    });
});

app.post('/api/salas/rol', authStep, (req, res) => {
    res.status(403).json({ error: 'El perfil se asigna desde la lista autorizada y no puede cambiarse desde la sesión.' });
});

function generarFechasRecurrencia(fechaInicio, fechaTermino, frecuencia) {
    const parseIso = value => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
        const [year, month, day] = value.split('-').map(Number);
        const date = new Date(Date.UTC(year, month - 1, day));
        return date.toISOString().slice(0, 10) === value ? date : null;
    };
    const start = parseIso(fechaInicio);
    const end = parseIso(fechaTermino);
    if (!start) return { error: 'La fecha de inicio no es válida.' };
    if (!frecuencia) return { dates: [fechaInicio], frequency: null, endDate: null };
    if (!['DAILY', 'WEEKLY', 'MONTHLY'].includes(frecuencia) || !end || end <= start) {
        return { error: 'Selecciona una frecuencia válida y una fecha de término posterior al inicio.' };
    }
    const maxEnd = new Date(start);
    maxEnd.setUTCFullYear(maxEnd.getUTCFullYear() + 2);
    if (end > maxEnd) return { error: 'La recurrencia no puede superar dos años.' };

    const dates = [];
    let current = new Date(start);
    let monthOffset = 0;
    const anchorDay = start.getUTCDate();
    while (current <= end) {
        dates.push(current.toISOString().slice(0, 10));
        if (dates.length > 366) return { error: 'La serie supera el máximo de 366 ocurrencias.' };
        if (frecuencia === 'DAILY') current.setUTCDate(current.getUTCDate() + 1);
        if (frecuencia === 'WEEKLY') current.setUTCDate(current.getUTCDate() + 7);
        if (frecuencia === 'MONTHLY') {
            monthOffset++;
            const nextMonth = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + monthOffset, 1));
            const lastDay = new Date(Date.UTC(nextMonth.getUTCFullYear(), nextMonth.getUTCMonth() + 1, 0)).getUTCDate();
            nextMonth.setUTCDate(Math.min(anchorDay, lastDay));
            current = nextMonth;
        }
    }
    return { dates, frequency: frecuencia, endDate: fechaTermino };
}

app.post('/api/salas/reservas', authStep, salaPuedeSolicitar, (req, res) => {
    const { date, room, start, end, title, type, capacity, equipment, notes, recurrence, recurrenceFrequency, recurrenceEndDate } = req.body;
    if (!date || !room || !start || !end || !title) return res.status(400).json({ error: 'Datos incompletos' });

    const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!timePattern.test(start) || !timePattern.test(end)) return res.status(400).json({ error: 'Horario inválido' });
    const minutes = value => { const [h, m] = value.split(':').map(Number); return h * 60 + m; };
    if (minutes(end) <= minutes(start)) return res.status(400).json({ error: 'Horario inválido' });
    const series = generarFechasRecurrencia(date, recurrence ? recurrenceEndDate : null, recurrence ? recurrenceFrequency : null);
    if (series.error) return res.status(400).json({ error: series.error });

    conTransaccionJson(res, (connection, rollback, commit) => {
        connection.query(`SELECT s.codigo, s.capacidad, s.estado,
                     COALESCE((SELECT c.nombre_display FROM SalaReservas_ConfiguracionSalas c WHERE c.codigo=s.codigo),s.nombre) AS nombre
                  FROM SalaReservas_Salas s WHERE s.codigo = ? FOR UPDATE`, [room], (err, rooms) => {
        if (err || !rooms.length) return rollback(400, { error: 'Sala no encontrada' });

        const conflictSql = `
            SELECT external_id, titulo, fecha
            FROM SalaReservas_Solicitudes
            WHERE sala_codigo = ? AND fecha IN (?)
              AND estado IN ('APPROVED','PROGRESS','PENDING','CONFLICT')
              AND hora_inicio < ? AND hora_fin > ?`;

        connection.query(conflictSql, [room, series.dates, end, start], (conflictErr, conflicts) => {
            if (conflictErr) return rollback(500, { error: 'No se pudo verificar disponibilidad' });
            connection.query(`SELECT a.id_actividad, a.fecha, a.hora AS start,
                                     COALESCE(a.hora_fin,'23:59') AS end,
                                     a.descripcion_actividad AS title, a.lugar_espacio AS place
                              FROM Actividades a
                              WHERE DATE(a.fecha) IN (?) AND a.hora < ? AND COALESCE(a.hora_fin,'23:59') > ?`,
                [series.dates, end, start], (activityErr, activityRows) => {
            if (activityErr) return rollback(500, { error: 'No se pudo verificar disponibilidad con Actividades.' });
            const activityConflicts = (activityRows || []).filter(activity => actividadCoincideSala(activity.place, rooms[0]));
            if (series.frequency && (conflicts.length || activityConflicts.length)) {
                return rollback(409, {
                    error: 'No se creó la serie porque una o más repeticiones chocan con eventos de alguno de los sistemas.',
                    conflicts: [
                        ...conflicts.map(item => ({ id: item.external_id, title: item.titulo, source: 'Reserva de Salas' })),
                        ...activityConflicts.map(item => ({ id: `ACT-${item.id_actividad}`, title: item.title, source: 'Actividades' }))
                    ]
                });
            }

            salaReservasObtenerRol(req.session.rut, req.session, role => {
                const conflictDates = new Set([...(conflicts || []), ...activityConflicts].map(item => item.fecha instanceof Date
                    ? item.fecha.toISOString().slice(0, 10)
                    : String(item.fecha).slice(0, 10)));
                const groupId = series.frequency ? crypto.randomUUID() : null;
                const created = [];
                const saveOccurrence = index => {
                    if (index >= series.dates.length) {
                        return commit({ id: created[0].id, ids: created.map(item => item.id), status: created[0].status, recurrenceGroupId: groupId, occurrences: created.length }, 201);
                    }
                    const occurrenceDate = series.dates[index];
                    const status = conflictDates.has(occurrenceDate) ? 'CONFLICT' : (req.salasRole === 'DOCENTE' ? 'PENDING' : 'APPROVED');
                    const code = 'SOL-LOCAL-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex');
                    connection.query(`INSERT INTO SalaReservas_Solicitudes
                        (external_id,sala_codigo,fecha,hora_inicio,hora_fin,titulo,tipo,estado,
                         solicitante_rut,solicitante_nombre,unidad,capacidad,equipamiento,notas,creado_por_rut,
                         recurrence_group_id,recurrence_frequency,recurrence_end_date)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                        [code, room, occurrenceDate, start, end, title, type || 'Clase Regular', status,
                         req.session.rut, req.session.nombre || req.session.rut,
                         'Sede Chillán', Number(capacity) || rooms[0].capacidad,
                         equipment || 'Estándar', notes || 'Sin observaciones.', req.session.rut,
                         groupId, series.frequency, series.endDate],
                        (insertErr, result) => {
                            if (insertErr) return rollback(500, { error: 'No se pudo crear la serie de reservas.' });
                            connection.query(`INSERT INTO SalaReservas_Historial
                                      (solicitud_id,estado,detalle,actor_rut,actor_nombre)
                                      VALUES (?,?,?,?,?)`,
                                [result.insertId, status, groupId ? `Ocurrencia de serie ${groupId}` : (req.salasRole === 'DOCENTE' ? 'Solicitud enviada desde Reserva de Salas' : 'Creada desde Reserva de Salas'), req.session.rut, req.session.nombre || req.session.rut],
                                historyErr => {
                                    if (historyErr) return rollback(500, { error: 'No se pudo registrar el historial de la reserva.' });
                                    created.push({ id: code, status });
                                    saveOccurrence(index + 1);
                                });
                        });
                };
                saveOccurrence(0);
            });
            });
        });
    });
    });
});

app.patch('/api/salas/reservas/:id', authStep, salaEscritura, (req, res) => {
    const { date, room, start, end, title, type, capacity, equipment, notes } = req.body;
    const validDate = generarFechasRecurrencia(date, null, null);
    const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (validDate.error || !room || !title || !timePattern.test(start || '') || !timePattern.test(end || '') || end <= start) {
        return res.status(400).json({ error: 'Completa fecha, sala, actividad y un horario válido.' });
    }

    conTransaccionJson(res, (connection, rollback, commit) => {
        connection.query(`SELECT * FROM SalaReservas_Solicitudes WHERE external_id = ? FOR UPDATE`, [req.params.id], (selectErr, rows) => {
            if (selectErr || !rows.length) return rollback(404, { error: 'Reserva no encontrada.' });
            const current = rows[0];
                 connection.query(`SELECT s.codigo, s.capacidad,
                              COALESCE((SELECT c.nombre_display FROM SalaReservas_ConfiguracionSalas c WHERE c.codigo=s.codigo),s.nombre) AS nombre
                          FROM SalaReservas_Salas s WHERE s.codigo = ? FOR UPDATE`, [room], (roomErr, rooms) => {
                if (roomErr || !rooms.length) return rollback(400, { error: 'Sala no encontrada.' });
                connection.query(`SELECT external_id, titulo FROM SalaReservas_Solicitudes
                          WHERE sala_codigo = ? AND fecha = ? AND external_id <> ?
                            AND estado IN ('APPROVED','PROGRESS','PENDING','CONFLICT')
                            AND hora_inicio < ? AND hora_fin > ?`,
                    [room, date, current.external_id, end, start], (conflictErr, conflicts) => {
                        if (conflictErr) return rollback(500, { error: 'No se pudo verificar disponibilidad.' });
                        connection.query(`SELECT a.id_actividad, a.descripcion_actividad AS title, a.lugar_espacio AS place
                                          FROM Actividades a WHERE DATE(a.fecha)=? AND a.hora < ?
                                            AND COALESCE(a.hora_fin,'23:59') > ?`,
                            [date, end, start], (activityErr, activityRows) => {
                        if (activityErr) return rollback(500, { error: 'No se pudo verificar disponibilidad con Actividades.' });
                        const activityConflicts = (activityRows || []).filter(activity => actividadCoincideSala(activity.place, rooms[0]));
                        if (conflicts.length || activityConflicts.length) return rollback(409, { error: 'Existe un conflicto de horario en reservas o actividades.' });
                        connection.query(`UPDATE SalaReservas_Solicitudes
                                  SET sala_codigo=?, fecha=?, hora_inicio=?, hora_fin=?, titulo=?, tipo=?,
                                      capacidad=?, equipamiento=?, notas=?
                                  WHERE id=?`,
                            [room, date, start, end, title, type || current.tipo,
                             Number(capacity) || rooms[0].capacidad, equipment || 'Estándar', notes || '', current.id], updateErr => {
                                if (updateErr) return rollback(500, { error: 'No se pudo actualizar la reserva.' });
                                connection.query(`INSERT INTO SalaReservas_Historial
                                          (solicitud_id,estado,detalle,actor_rut,actor_nombre)
                                          VALUES (?,?,?,?,?)`,
                                    [current.id, current.estado, 'Se editó esta ocurrencia desde Reserva de Salas', req.session.rut, req.session.nombre || req.session.rut], historyErr => {
                                        if (historyErr) return rollback(500, { error: 'No se pudo registrar el historial.' });
                                        commit({ id: current.external_id, status: current.estado, recurrenceGroupId: current.recurrence_group_id || null });
                                    });
                            });
                        });
                    });
            });
        });
    });
});

app.patch('/api/salas/reservas/:id/estado', authStep, salaEscritura, (req, res) => {
    const { status } = req.body;
    if (!['APPROVED', 'REJECTED', 'PENDING'].includes(status)) return res.status(400).json({ error: 'Estado inválido' });

    conTransaccionJson(res, (connection, rollback, commit) => {
        connection.query(`SELECT * FROM SalaReservas_Solicitudes WHERE external_id = ? FOR UPDATE`, [req.params.id], (err, rows) => {
            if (err || !rows.length) return rollback(404, { error: 'Reserva no encontrada' });
            const reservation = rows[0];
            if (req.salasRole === 'REVISOR' && !['PENDING', 'CONFLICT'].includes(reservation.estado)) {
                return rollback(403, { error: 'Esta solicitud ya fue resuelta' });
            }
                 connection.query(`SELECT s.codigo,
                              COALESCE((SELECT c.nombre_display FROM SalaReservas_ConfiguracionSalas c WHERE c.codigo=s.codigo),s.nombre) AS nombre
                          FROM SalaReservas_Salas s WHERE s.codigo = ? FOR UPDATE`, [reservation.sala_codigo], (roomErr, roomRows) => {
                if (roomErr) return rollback(500, { error: 'No se pudo bloquear la sala para revisar el horario.' });
                const update = () => connection.query(`UPDATE SalaReservas_Solicitudes
                    SET estado = ?, aprobado_una_vez = aprobado_una_vez OR ? WHERE id = ?`,
                    [status, status === 'APPROVED', reservation.id], updateErr => {
                        if (updateErr) return rollback(500, { error: 'No se pudo actualizar la reserva' });
                        connection.query(`INSERT INTO SalaReservas_Historial
                            (solicitud_id,estado,detalle,actor_rut,actor_nombre) VALUES (?,?,?,?,?)`,
                            [reservation.id, status, `Resuelto por ${req.salasRole}`, req.session.rut, req.session.nombre || req.session.rut], historyErr => {
                                if (historyErr) return rollback(500, { error: 'No se pudo guardar el historial.' });
                                commit({ id: reservation.external_id, status });
                            });
                    });
                if (status !== 'APPROVED') return update();
                if (req.salasRole !== 'SOPORTE_ADMIN' && (reservation.aprobado_una_vez || reservation.estado === 'APPROVED')) {
                    return rollback(409, { error: 'La reserva ya fue aprobada una vez' });
                }
                connection.query(`SELECT a.id_actividad, a.lugar_espacio AS place FROM Actividades a
                    WHERE DATE(a.fecha)=? AND a.hora < ? AND COALESCE(a.hora_fin,'23:59') > ?`,
                    [reservation.fecha, reservation.hora_fin, reservation.hora_inicio], (activityErr, activityRows) => {
                    if (activityErr) return rollback(500, { error: 'No se pudo verificar conflictos con Actividades.' });
                    if ((activityRows || []).some(activity => actividadCoincideSala(activity.place, roomRows[0]))) {
                        return rollback(409, { error: 'Existe conflicto con una actividad del sistema de Actividades.' });
                    }
                connection.query(`SELECT id FROM SalaReservas_Solicitudes
                    WHERE sala_codigo = ? AND fecha = ? AND estado IN ('APPROVED','PROGRESS')
                      AND external_id <> ? AND hora_inicio < ? AND hora_fin > ?`,
                    [reservation.sala_codigo, reservation.fecha, reservation.external_id, reservation.hora_fin, reservation.hora_inicio],
                    (conflictErr, conflicts) => {
                        if (conflictErr) return rollback(500, { error: 'Error al verificar conflicto' });
                        if (conflicts.length) return rollback(409, { error: 'Existe conflicto horario' });
                        update();
                    });
                    });
            });
        });
    });
});

app.delete('/api/salas/reservas/:id', authStep, salaPuedeSolicitar, (req, res) => {
    conTransaccionJson(res, (connection, rollback, commit) => {
        connection.query(`SELECT * FROM SalaReservas_Solicitudes WHERE external_id=? FOR UPDATE`, [req.params.id], (lookupErr, rows) => {
            if (lookupErr) return rollback(500, { error: 'No se pudo buscar la solicitud.' });
            if (!rows.length) return rollback(404, { error: 'Reserva no encontrada.' });
            const reservation = rows[0];
            if (req.salasRole !== 'SOPORTE_ADMIN' && reservation.solicitante_rut !== req.session.rut) {
                return rollback(403, { error: 'Solo puedes retirar tus propias solicitudes.' });
            }
            if (['REJECTED','PAST'].includes(reservation.estado)) {
                return rollback(409, { error: 'La solicitud ya fue retirada o finalizada.' });
            }
            connection.query(`UPDATE SalaReservas_Solicitudes SET estado='REJECTED' WHERE id=?`, [reservation.id], updateErr => {
                if (updateErr) return rollback(500, { error: 'No se pudo retirar la solicitud.' });
                const detail = req.salasRole === 'SOPORTE_ADMIN' ? 'Reserva cancelada por soporte' : 'Solicitud retirada por quien la creó';
                connection.query(`INSERT INTO SalaReservas_Historial
                    (solicitud_id,estado,detalle,actor_rut,actor_nombre) VALUES (?,?,?,?,?)`,
                    [reservation.id,'REJECTED',detail,req.session.rut,req.session.nombre||req.session.rut], historyErr => {
                        if (historyErr) return rollback(500, { error: 'No se pudo registrar la acción en el historial.' });
                        commit({ ok:true, id:reservation.external_id, status:'REJECTED' });
                    });
            });
        });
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
        if (rows && rows.length) return callback(null, rows[0]);

        const reservationSql = `SELECT r.external_id, r.titulo, r.hora_inicio AS hora, r.hora_fin,
                                       s.codigo, COALESCE(c.nombre_display,s.nombre) AS nombre_sala
                                FROM SalaReservas_Solicitudes r
                                JOIN SalaReservas_Salas s ON s.codigo=r.sala_codigo
                                LEFT JOIN SalaReservas_ConfiguracionSalas c ON c.codigo=s.codigo
                                WHERE r.fecha=? AND r.estado IN ('APPROVED','PROGRESS','PENDING','CONFLICT')
                                  AND r.hora_inicio < ? AND r.hora_fin > ?
                                ORDER BY r.hora_inicio LIMIT 50`;
        db.query(reservationSql, [fecha, horaFin, horaInicio], (reservationErr, reservations) => {
            if (reservationErr) return callback(reservationErr);
            const conflict = (reservations || []).find(reservation => actividadCoincideSala(lugar, {
                codigo: reservation.codigo,
                nombre: reservation.nombre_sala
            }));
            if (!conflict) return callback(null, null);
            callback(null, {
                descripcion_actividad: conflict.titulo,
                hora: String(conflict.hora).slice(0, 5),
                hora_fin: String(conflict.hora_fin).slice(0, 5),
                nombre_organizacion: 'Sistema de Reservas de Salas',
                source: 'ROOM_RESERVATION'
            });
        });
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

app.get('/api/salas/usuarios', authStep, salaSoloSoporte, (req, res) => {
    db.query(`SELECT u.rut, u.nombre, u.correo, u.tipo,
                     (SELECT r.rol FROM SalaReservas_Roles r WHERE r.rut = u.rut
                      ORDER BY FIELD(r.rol,'SOPORTE_ADMIN','REVISOR','DOCENTE') LIMIT 1) AS rol
              FROM Usuario u ORDER BY u.nombre, u.rut`, (err, users) => {
        if (err) return res.status(500).json({ error: 'No se pudieron cargar los usuarios.' });
        res.json({ users: users || [] });
    });
});

app.post('/api/salas/usuarios', authStep, salaSoloSoporte, (req, res) => {
    const rut = String(req.body.rut || '').replace(/[^0-9kK]/g, '').slice(0, 12);
    const nombre = String(req.body.nombre || '').trim().slice(0, 50);
    const contrasena = String(req.body.contrasena || '').trim().slice(0, 12);
    const correo = String(req.body.correo || '').trim().slice(0, 100);
    if (!rut || !nombre || !/^[0-9]{1,11}[0-9kK]?$/.test(rut)) {
        return res.status(400).json({ error: 'RUT y nombre válidos son obligatorios.' });
    }
    const assignedRole = salaUsuarioEsRevisor(rut) ? 'REVISOR' : 'DOCENTE';

    conTransaccionJson(res, (connection, rollback, commit) => {
        connection.query(`SELECT rut FROM Usuario WHERE rut = ?`, [rut], (lookupErr, existing) => {
            if (lookupErr) return rollback(500, { error: 'No se pudo verificar el usuario.' });
            if (!existing.length && !contrasena) return rollback(400, { error: 'La contraseña es obligatoria para usuarios nuevos.' });
            const saveSql = existing.length && !contrasena
                ? `UPDATE Usuario SET nombre=?, correo=? WHERE rut=?`
                : `INSERT INTO Usuario (rut,contrasena,nombre,correo,tipo) VALUES (?,?,?,?,'A')
                   ON DUPLICATE KEY UPDATE contrasena=VALUES(contrasena),nombre=VALUES(nombre),correo=VALUES(correo)`;
            const saveParams = existing.length && !contrasena
                ? [nombre, correo || null, rut]
                : [rut, contrasena, nombre, correo || null];
            connection.query(saveSql, saveParams, saveErr => {
                if (saveErr) return rollback(500, { error: 'No se pudo guardar el usuario.' });
                connection.query(`SELECT 1 FROM SalaReservas_Roles WHERE rut=? AND rol='SOPORTE_ADMIN' LIMIT 1`, [rut], (supportErr, supportRows) => {
                    if (supportErr) return rollback(500, { error: 'No se pudo verificar el perfil administrativo.' });
                    if (supportRows.length) {
                        return commit({ ok: true, rut, role: 'SOPORTE_ADMIN' });
                    }
                    connection.query(`DELETE FROM SalaReservas_Roles WHERE rut=?`, [rut], deleteErr => {
                        if (deleteErr) return rollback(500, { error: 'No se pudo actualizar el perfil.' });
                        connection.query(`INSERT INTO SalaReservas_Roles (rut,rol) VALUES (?,?)`, [rut, assignedRole], roleErr => {
                            if (roleErr) return rollback(500, { error: 'No se pudo guardar el perfil.' });
                            commit({ ok: true, rut, role: assignedRole }, existing.length ? 200 : 201);
                        });
                    });
                });
            });
        });
    });
});

app.post('/api/salas/salas', authStep, salaSoloSoporte, (req, res) => {
    const rooms = Array.isArray(req.body) ? req.body : (req.body.rooms || []);
    if (!rooms.length) return res.status(400).json({ error: 'Datos de salas incompletos.' });
    conTransaccionJson(res, (connection, rollback, commit) => {
        let index = 0;
        const saveNext = () => {
            if (index >= rooms.length) return commit({ ok: true });
            const room = rooms[index++];
            if (!room || !room.code) return rollback(400, { error: 'Código de sala inválido.' });
            const status = room.status === 'MAINTENANCE' ? 'MAINTENANCE' : 'AVAILABLE';
            connection.query(`SELECT codigo FROM SalaReservas_Salas WHERE codigo=?`, [room.code], (lookupErr, matches) => {
                if (lookupErr || !matches.length) return rollback(400, { error: 'No se encontró una sala para actualizar.' });
                connection.query(`UPDATE SalaReservas_Salas SET estado=? WHERE codigo=?`, [status, room.code], updateErr => {
                    if (updateErr) return rollback(500, { error: 'No se pudo actualizar el estado de sala.' });
                    const name = String(room.name || '').trim().slice(0, 120);
                    if (!name) return saveNext();
                    connection.query(`INSERT INTO SalaReservas_ConfiguracionSalas (codigo,nombre_display) VALUES (?,?)
                              ON DUPLICATE KEY UPDATE nombre_display=VALUES(nombre_display)`, [room.code, name], nameErr => {
                        if (nameErr) return rollback(500, { error: 'No se pudo actualizar el nombre visible de la sala.' });
                        saveNext();
                    });
                });
            });
        };
        saveNext();
    });
});

// Middleware para capturar el Error 404
app.use((req, res, next) => {
    res.status(404).render('404', { url: req.originalUrl });
});

app.listen(3000, () => console.log(`Servidor corriendo en http://localhost:3000`));
# Sistema UCSC — Actividades y Reserva de Salas

Aplicación web Express/EJS/MySQL para gestionar actividades institucionales y reservas de salas.

## Requisitos

- Node.js 18 o superior
- MySQL
- Dependencias: `npm install`

## Configuración local

1. Copia `.env.example` como `.env`.
2. Completa las variables privadas de base de datos y correo.
3. Instala dependencias:

```bash
npm install
```

4. Inicia el servidor:

```bash
npm start
```

La aplicación utiliza `http://localhost:3000` por defecto.

## Variables de entorno

- `DB_HOST`: servidor de MySQL
- `DB_SOCKET_PATH`: socket local opcional
- `DB_USER`: usuario de MySQL
- `DB_PASSWORD`: contraseña de MySQL
- `DB_NAME`: nombre de la base de datos
- `SESSION_SECRET`: clave privada de sesiones
- `MAIL_USER`: cuenta Gmail remitente
- `MAIL_PASSWORD`: contraseña o contraseña de aplicación Gmail
- `SALA_REVISOR_RUTS`: RUTs separados por coma de las tres cuentas autorizadas para revisión. El valor de ejemplo corresponde a las cuentas de Valesca, Constanza y Jacqueline; usa los RUTs correctos del entorno al desplegar.

## Cambios de Reserva de Salas

Antes de iniciar la versión con recurrencias, ejecutar una vez `db/migrations/20261228_reservas_recurrencia_salas.sql` sobre la base `Actividades`, después de crear las tablas `SalaReservas_*`. La migración agrega metadatos de recurrencia y una tabla separada para nombres visibles; no modifica códigos de sala ni reservas existentes.

- Las cuentas asociadas a `SOPORTE_ADMIN` en `SalaReservas_Roles` pueden administrar reservas, usuarios, estados y nombres visibles de salas. El rol de soporte no se puede otorgar desde el formulario de usuarios.
- Solo las cuentas configuradas en `SALA_REVISOR_RUTS` reciben permisos de revisor y pueden crear reservas, editar sus ocurrencias y resolver solicitudes pendientes. Todas las demás cuentas tienen acceso de solo lectura. El servidor aplica la autorización en cada endpoint; no depende del navegador.
- Las cuentas restantes usan el perfil `DOCENTE`: pueden crear solicitudes (incluidas las recurrentes), consultar la agenda completa y retirar únicamente sus propias solicitudes; no pueden aprobar ni editar reservas.
- La campana consulta acciones recientes desde el historial cada 10 segundos. Docente ve cambios de sus propias solicitudes; Revisor y Soporte ven acciones de otras cuentas. El sonido se activa explícitamente desde el panel de notificaciones para respetar el bloqueo de audio automático del navegador.
- Las reservas recurrentes permiten frecuencia diaria, semanal o mensual, con término inclusivo hasta un máximo de dos años y 366 ocurrencias. Si cualquier fecha de la nueva serie tiene conflicto, no se guarda ninguna ocurrencia. Al editar una serie, el cambio afecta solo la ocurrencia seleccionada; el resto de la serie permanece intacto.
- Para cambiar nombres de salas, completar las filas de ejemplo de `db/migrations/plantilla_nombres_salas.sql` y ejecutarlas. Se conserva `SalaReservas_Salas.codigo`, que es la clave usada por las reservas históricas; los nombres nuevos se guardan como etiquetas de presentación.

## Sincronización entre sistemas

MySQL es la fuente única. `/api/salas/datos` combina reservas y actividades sin duplicar registros. Ambos calendarios presentan los dos tipos de evento en las mismas ranuras, los distinguen por color y muestran su sistema de origen al abrir el detalle. El dashboard también ofrece el panel de reservas y sincroniza cada 10 segundos.

La ubicación de una actividad se vincula a una sala por su código o nombre visible; los lugares compuestos como `106-105` ocupan cada sala correspondiente. Los lugares sin equivalencia en el inventario aparecen como ubicaciones externas y no bloquean una sala concreta. Crear o aprobar una reserva y crear o editar una actividad verifican conflictos entre ambos sistemas.

## Cambio de códigos de salas

La migración preparada está en `db/migrations/20261228_actualizar_codigos_salas.sql`; su reversión posterior al commit está en `db/migrations/rollback_20261228_actualizar_codigos_salas.sql`. Ejecutarla con la aplicación en mantenimiento o sin escrituras de reservas. Crea respaldos con sufijo `codigos_backup_20261228` y valida colisiones, reservas remapeadas y reservas huérfanas. No se debe ejecutar más de una vez con esos nombres de respaldo.

El esquema local verificado usa `SalaReservas_Salas.id` como clave primaria y `codigo` como clave única. `SalaReservas_Solicitudes.sala_codigo` referencia esa clave mediante `fk_sala_reserva_sala`; inicialmente era `ON UPDATE NO ACTION`, por lo que la migración la cambia a `ON UPDATE CASCADE` antes de cambiar los códigos dentro de una transacción. Los cuatro mapeos son CH-LA1→CH-110, CH-LA2→CH-111, CH-AUD→CH-200 y CH-108→CH-213.

El frontend de reservas obtiene los códigos desde la base de datos. El backend conserva alias de ubicaciones históricas en `app.js`, y `importar_salas.js` normaliza futuras importaciones. El snapshot público `public/data/salas.json` también fue actualizado; se guardó una copia previa `public/data/salas.json.backup-codigos-20261228`. El script `actualizar_codigos_salas_json.js` valida y respalda el snapshot antes de modificarlo, y no sobrescribe un respaldo existente.

El cambio de sala ya se aplicó en la base local. Para Actividades, `views/crear-actividad.ejs` y el selector de edición del dashboard muestran los cuatro códigos nuevos. Las ubicaciones históricas equivalentes de `Actividades.lugar_espacio` también se normalizaron con respaldo: usa `db/migrations/20261230_actualizar_ubicaciones_actividades.sql` para documentar esa operación y `db/migrations/rollback_20261230_actualizar_ubicaciones_actividades.sql` para revertir únicamente esas ubicaciones. Las reservas existentes conservaron sus IDs y relaciones; la FK actualiza `sala_codigo` en cascada.

## Datos locales

Los respaldos SQL, archivos Excel y algunos datos generados pueden contener información sensible o registros de prueba. Estos archivos están excluidos de Git mediante `.gitignore` y permanecen disponibles en la copia local.

## Scripts

- `npm start`: inicia el servidor
- `node --check app.js`: valida la sintaxis del servidor

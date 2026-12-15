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

## Datos locales

Los respaldos SQL, archivos Excel y algunos datos generados pueden contener información sensible o registros de prueba. Estos archivos están excluidos de Git mediante `.gitignore` y permanecen disponibles en la copia local.

## Scripts

- `npm start`: inicia el servidor
- `node --check app.js`: valida la sintaxis del servidor

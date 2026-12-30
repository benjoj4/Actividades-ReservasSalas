-- Aplicar una sola vez en la base Actividades después de crear las tablas SalaReservas_*.
-- Las columnas de recurrencia quedan en cada ocurrencia para mantener compatible el calendario existente.

ALTER TABLE SalaReservas_Solicitudes
    ADD COLUMN recurrence_group_id CHAR(36) NULL,
    ADD COLUMN recurrence_frequency ENUM('DAILY', 'WEEKLY', 'MONTHLY') NULL,
    ADD COLUMN recurrence_end_date DATE NULL,
    ADD INDEX idx_sala_reservas_recurrencia (recurrence_group_id),
    ADD INDEX idx_sala_reservas_disponibilidad (sala_codigo, fecha, estado);

-- Nombres visibles desacoplados del código estable de sala: cambiar el rótulo
-- no modifica reservas históricas ni sus relaciones.
CREATE TABLE IF NOT EXISTS SalaReservas_ConfiguracionSalas (
    codigo VARCHAR(50) NOT NULL,
    nombre_display VARCHAR(120) NOT NULL,
    actualizado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (codigo)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

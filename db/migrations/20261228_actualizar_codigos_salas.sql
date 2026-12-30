-- Renombrado seguro de códigos de sala (MySQL 8 / InnoDB).
-- Mapeos:
--   CH-LA1 -> CH-110, CH-LA2 -> CH-111, CH-AUD -> CH-200, CH-108 -> CH-213
--
-- Esquema verificado en la instancia local:
--   SalaReservas_Salas.id es PK; codigo tiene UNIQUE uq_sala_codigo.
--   SalaReservas_Solicitudes.sala_codigo referencia codigo mediante
--   fk_sala_reserva_sala, actualmente ON UPDATE NO ACTION.
--   SalaReservas_ConfiguracionSalas.codigo también guarda códigos, sin FK.
--
-- Importante: CREATE TABLE y ALTER TABLE hacen commit implícito en MySQL.
-- Primero se guardan copias de respaldo. Luego se cambia la FK a ON UPDATE
-- CASCADE (DDL); finalmente todas las filas cambian dentro de una transacción.
-- Ejecutar con la aplicación en mantenimiento o sin escrituras de reservas,
-- desde la creación de respaldos hasta terminar la verificación.
-- Si falla el procedimiento, su handler hace ROLLBACK. Para deshacer después
-- de COMMIT, usar db/migrations/rollback_20261228_actualizar_codigos_salas.sql.
-- No ejecutar dos veces: los nombres de respaldo tienen que ser nuevos.

DELIMITER $$
DROP PROCEDURE IF EXISTS validar_codigos_salas_20261228$$
CREATE PROCEDURE validar_codigos_salas_20261228()
BEGIN
    IF (SELECT COUNT(*) FROM SalaReservas_Salas
        WHERE codigo IN ('CH-LA1','CH-LA2','CH-AUD','CH-108')) <> 4 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Preflight: no existen exactamente las 4 salas de origen.';
    END IF;

    IF (SELECT COUNT(*) FROM SalaReservas_Salas
        WHERE codigo IN ('CH-110','CH-111','CH-200','CH-213')) <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Preflight: al menos un código de destino ya está ocupado.';
    END IF;

    IF (SELECT COUNT(*) FROM SalaReservas_ConfiguracionSalas
        WHERE codigo IN ('CH-110','CH-111','CH-200','CH-213')) <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Preflight: al menos un código destino ya tiene un nombre visible configurado.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.KEY_COLUMN_USAGE
        WHERE CONSTRAINT_SCHEMA = DATABASE()
          AND TABLE_NAME = 'SalaReservas_Solicitudes'
          AND COLUMN_NAME = 'sala_codigo'
          AND CONSTRAINT_NAME = 'fk_sala_reserva_sala'
          AND REFERENCED_TABLE_NAME = 'SalaReservas_Salas'
          AND REFERENCED_COLUMN_NAME = 'codigo'
    ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Preflight: no coincide la FK esperada; detener y revisar el esquema.';
    END IF;

    IF (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE
        WHERE CONSTRAINT_SCHEMA = DATABASE()
          AND REFERENCED_TABLE_NAME = 'SalaReservas_Salas'
          AND REFERENCED_COLUMN_NAME = 'codigo') <> 1 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Preflight: hay referencias FK adicionales; adaptar la migración antes de continuar.';
    END IF;
END$$
CALL validar_codigos_salas_20261228()$$
DROP PROCEDURE validar_codigos_salas_20261228$$
DELIMITER ;

-- CREATE TABLE fallará si ya existe un respaldo con estos nombres; no borrarlo
-- automáticamente, pues puede ser necesario para la reversión.
CREATE TABLE SalaReservas_Salas_codigos_backup_20261228 AS
SELECT * FROM SalaReservas_Salas
WHERE codigo IN ('CH-LA1','CH-LA2','CH-AUD','CH-108');

CREATE TABLE SalaReservas_Solicitudes_codigos_backup_20261228 AS
SELECT * FROM SalaReservas_Solicitudes
WHERE sala_codigo IN ('CH-LA1','CH-LA2','CH-AUD','CH-108');

CREATE TABLE SalaReservas_ConfiguracionSalas_codigos_backup_20261228 AS
SELECT * FROM SalaReservas_ConfiguracionSalas
WHERE codigo IN ('CH-LA1','CH-LA2','CH-AUD','CH-108');

-- La FK estaba en NO ACTION; se habilita cascada para conservar cada reserva
-- apuntando al mismo registro de sala al cambiar su clave candidata.
ALTER TABLE SalaReservas_Solicitudes
    DROP FOREIGN KEY fk_sala_reserva_sala;

ALTER TABLE SalaReservas_Solicitudes
    ADD CONSTRAINT fk_sala_reserva_sala
    FOREIGN KEY (sala_codigo) REFERENCES SalaReservas_Salas (codigo)
    ON UPDATE CASCADE ON DELETE NO ACTION;

DELIMITER $$
DROP PROCEDURE IF EXISTS actualizar_codigos_salas_20261228$$
CREATE PROCEDURE actualizar_codigos_salas_20261228()
BEGIN
    DECLARE v_backup_reservas BIGINT DEFAULT 0;
    DECLARE v_reservas_actuales BIGINT DEFAULT 0;
    DECLARE v_reservas_no_mapeadas BIGINT DEFAULT 0;
    DECLARE v_huerfanas BIGINT DEFAULT 0;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    START TRANSACTION;

    UPDATE SalaReservas_Salas
    SET nombre = CASE codigo
            WHEN 'CH-LA1' THEN 'Sala CH-110'
            WHEN 'CH-LA2' THEN 'Sala CH-111'
            WHEN 'CH-AUD' THEN 'Sala CH-200'
            WHEN 'CH-108' THEN 'Sala CH-213'
        END,
        codigo = CASE codigo
            WHEN 'CH-LA1' THEN 'CH-110'
            WHEN 'CH-LA2' THEN 'CH-111'
            WHEN 'CH-AUD' THEN 'CH-200'
            WHEN 'CH-108' THEN 'CH-213'
        END
    WHERE codigo IN ('CH-LA1','CH-LA2','CH-AUD','CH-108');

    -- SalaReservas_Solicitudes.sala_codigo se actualiza automáticamente por FK.
    UPDATE SalaReservas_ConfiguracionSalas
    SET codigo = CASE codigo
            WHEN 'CH-LA1' THEN 'CH-110'
            WHEN 'CH-LA2' THEN 'CH-111'
            WHEN 'CH-AUD' THEN 'CH-200'
            WHEN 'CH-108' THEN 'CH-213'
        END
    WHERE codigo IN ('CH-LA1','CH-LA2','CH-AUD','CH-108');
    IF (SELECT COUNT(*) FROM SalaReservas_Salas
        WHERE codigo IN ('CH-110','CH-111','CH-200','CH-213')) <> 4 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Validación fallida: no quedaron los cuatro códigos de destino.';
    END IF;

    IF (SELECT COUNT(*) FROM SalaReservas_Salas
        WHERE codigo IN ('CH-LA1','CH-LA2','CH-AUD','CH-108')) <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Validación fallida: quedaron códigos antiguos en salas.';
    END IF;

    SELECT COUNT(*) INTO v_backup_reservas
    FROM SalaReservas_Solicitudes_codigos_backup_20261228;

    SELECT COUNT(*) INTO v_reservas_actuales
    FROM SalaReservas_Solicitudes
    WHERE sala_codigo IN ('CH-110','CH-111','CH-200','CH-213');

    SELECT COUNT(*) INTO v_reservas_no_mapeadas
    FROM SalaReservas_Solicitudes_codigos_backup_20261228 b
    LEFT JOIN SalaReservas_Solicitudes r
      ON r.id = b.id
     AND r.sala_codigo = CASE b.sala_codigo
            WHEN 'CH-LA1' THEN 'CH-110'
            WHEN 'CH-LA2' THEN 'CH-111'
            WHEN 'CH-AUD' THEN 'CH-200'
            WHEN 'CH-108' THEN 'CH-213'
        END
    WHERE r.id IS NULL;

    IF v_backup_reservas <> v_reservas_actuales OR v_reservas_no_mapeadas <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Validación fallida: las reservas respaldadas no coinciden con las reservas remapeadas.';
    END IF;

    SELECT COUNT(*) INTO v_huerfanas
    FROM SalaReservas_Solicitudes r
    LEFT JOIN SalaReservas_Salas s ON s.codigo = r.sala_codigo
    WHERE s.codigo IS NULL;

    IF v_huerfanas <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Validación fallida: existen reservas huérfanas.';
    END IF;

    COMMIT;
END$$
CALL actualizar_codigos_salas_20261228()$$
DROP PROCEDURE actualizar_codigos_salas_20261228$$
DELIMITER ;

-- Verificación final solicitada: cuatro salas destino y cero códigos antiguos.
SELECT codigo, nombre, capacidad, estado
FROM SalaReservas_Salas
WHERE codigo IN ('CH-110','CH-111','CH-200','CH-213')
ORDER BY codigo;

SELECT
    SUM(codigo IN ('CH-110','CH-111','CH-200','CH-213')) AS salas_destino_encontradas,
    SUM(codigo IN ('CH-LA1','CH-LA2','CH-AUD','CH-108')) AS codigos_antiguos_restantes
FROM SalaReservas_Salas;

SELECT COUNT(*) AS reservas_huerfanas
FROM SalaReservas_Solicitudes r
LEFT JOIN SalaReservas_Salas s ON s.codigo = r.sala_codigo
WHERE s.codigo IS NULL;

SELECT sala_codigo, COUNT(*) AS reservas_conservadas
FROM SalaReservas_Solicitudes
WHERE sala_codigo IN ('CH-110','CH-111','CH-200','CH-213')
GROUP BY sala_codigo
ORDER BY sala_codigo;

-- Reversión posterior al COMMIT de 20261228_actualizar_codigos_salas.sql.
-- Requiere que las tres tablas *_codigos_backup_20261228 sigan disponibles.
-- Las reservas se restauran por ON UPDATE CASCADE al cambiar codigo en Sala.

DELIMITER $$
DROP PROCEDURE IF EXISTS rollback_codigos_salas_20261228$$
CREATE PROCEDURE rollback_codigos_salas_20261228()
BEGIN
    DECLARE v_huerfanas BIGINT DEFAULT 0;
    DECLARE v_reservas_no_restauradas BIGINT DEFAULT 0;
    DECLARE v_salas_restauradas BIGINT DEFAULT 0;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    IF (SELECT COUNT(*) FROM SalaReservas_Salas_codigos_backup_20261228) <> 4 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Rollback cancelado: falta el respaldo de las cuatro salas.';
    END IF;

    IF (SELECT COUNT(*) FROM SalaReservas_Salas
        WHERE codigo IN ('CH-LA1','CH-LA2','CH-AUD','CH-108')) <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Rollback cancelado: hay códigos originales ocupados.';
    END IF;

    START TRANSACTION;

    UPDATE SalaReservas_Salas s
    JOIN SalaReservas_Salas_codigos_backup_20261228 b ON b.id=s.id
    SET s.nombre=b.nombre,
        s.codigo=b.codigo;

    SELECT COUNT(*) INTO v_salas_restauradas
    FROM SalaReservas_Salas
    WHERE codigo IN ('CH-LA1','CH-LA2','CH-AUD','CH-108');

    IF v_salas_restauradas <> 4 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Rollback cancelado: no se recuperaron los cuatro códigos originales.';
    END IF;

    UPDATE SalaReservas_ConfiguracionSalas
    SET codigo = CASE codigo
            WHEN 'CH-110' THEN 'CH-LA1'
            WHEN 'CH-111' THEN 'CH-LA2'
            WHEN 'CH-200' THEN 'CH-AUD'
            WHEN 'CH-213' THEN 'CH-108'
        END
    WHERE codigo IN ('CH-110','CH-111','CH-200','CH-213');

    SELECT COUNT(*) INTO v_reservas_no_restauradas
    FROM SalaReservas_Solicitudes_codigos_backup_20261228 b
    LEFT JOIN SalaReservas_Solicitudes r
      ON r.id=b.id AND r.sala_codigo=b.sala_codigo
    WHERE r.id IS NULL;

    IF v_reservas_no_restauradas <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Rollback cancelado: las reservas respaldadas no recuperaron su código original.';
    END IF;

    SELECT COUNT(*) INTO v_huerfanas
    FROM SalaReservas_Solicitudes r
    LEFT JOIN SalaReservas_Salas s ON s.codigo=r.sala_codigo
    WHERE s.codigo IS NULL;

    IF v_huerfanas <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Rollback cancelado: existen reservas huérfanas.';
    END IF;

    COMMIT;
END$$
CALL rollback_codigos_salas_20261228()$$
DROP PROCEDURE rollback_codigos_salas_20261228$$
DELIMITER ;

-- Verificación de reversión: cuatro códigos originales y cero huérfanos.
SELECT codigo,nombre
FROM SalaReservas_Salas
WHERE codigo IN ('CH-LA1','CH-LA2','CH-AUD','CH-108')
ORDER BY codigo;

SELECT COUNT(*) AS reservas_huerfanas
FROM SalaReservas_Solicitudes r
LEFT JOIN SalaReservas_Salas s ON s.codigo=r.sala_codigo
WHERE s.codigo IS NULL;

-- Opcional: volver a la regla FK original (ON UPDATE NO ACTION).
-- ALTER TABLE SalaReservas_Solicitudes DROP FOREIGN KEY fk_sala_reserva_sala;
-- ALTER TABLE SalaReservas_Solicitudes
--     ADD CONSTRAINT fk_sala_reserva_sala
--     FOREIGN KEY (sala_codigo) REFERENCES SalaReservas_Salas (codigo)
--     ON UPDATE NO ACTION ON DELETE NO ACTION;

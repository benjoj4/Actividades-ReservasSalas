-- Restaura las ubicaciones originales de Actividades desde su respaldo.
-- Ejecutar solo si se requiere revertir 20261230_actualizar_ubicaciones_actividades.sql.

DELIMITER $$
DROP PROCEDURE IF EXISTS rollback_ubicaciones_actividades_20261230$$
CREATE PROCEDURE rollback_ubicaciones_actividades_20261230()
BEGIN
    DECLARE v_respaldo BIGINT DEFAULT 0;
    DECLARE v_no_restaurados BIGINT DEFAULT 0;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    SELECT COUNT(*) INTO v_respaldo FROM Actividades_ubicaciones_salas_backup_20261230;
    IF v_respaldo = 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Rollback cancelado: el respaldo no existe o está vacío.';
    END IF;

    START TRANSACTION;
    UPDATE Actividades a
    JOIN Actividades_ubicaciones_salas_backup_20261230 b ON b.id_actividad=a.id_actividad
    SET a.lugar_espacio=b.lugar_espacio;

    SELECT COUNT(*) INTO v_no_restaurados
    FROM Actividades_ubicaciones_salas_backup_20261230 b
    LEFT JOIN Actividades a ON a.id_actividad=b.id_actividad
      AND a.lugar_espacio <=> b.lugar_espacio
    WHERE a.id_actividad IS NULL;

    IF v_no_restaurados <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Rollback fallido: no se recuperaron todas las ubicaciones.';
    END IF;

    COMMIT;
END$$
CALL rollback_ubicaciones_actividades_20261230()$$
DROP PROCEDURE rollback_ubicaciones_actividades_20261230$$
DELIMITER ;

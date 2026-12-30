-- Normaliza también las ubicaciones históricas en el sistema de Actividades.
-- Se usa el código nuevo como ubicación canónica para que los detalles y la
-- agenda compartida muestren los mismos nombres que Reservas de Salas.
-- Ejecutar con la aplicación en mantenimiento. La tabla de respaldo se conserva
-- y el procedimiento valida cada actualización antes del COMMIT.

CREATE TABLE Actividades_ubicaciones_salas_backup_20261230 AS
SELECT * FROM Actividades
WHERE LOWER(TRIM(lugar_espacio)) IN (
    'ch-la1','laboratorio comp 1','laboratorio 1',
    'ch-la2','laboratorio comp','laboratorio comp 2',
    'ch-aud','auditorio',
    'ch-108','108','sala 108'
);

DELIMITER $$
DROP PROCEDURE IF EXISTS normalizar_ubicaciones_actividades_20261230$$
CREATE PROCEDURE normalizar_ubicaciones_actividades_20261230()
BEGIN
    DECLARE v_respaldo BIGINT DEFAULT 0;
    DECLARE v_no_actualizados BIGINT DEFAULT 0;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    START TRANSACTION;

    UPDATE Actividades
    SET lugar_espacio = CASE
        WHEN LOWER(TRIM(lugar_espacio)) IN ('ch-la1','laboratorio comp 1','laboratorio 1') THEN 'CH-110'
        WHEN LOWER(TRIM(lugar_espacio)) IN ('ch-la2','laboratorio comp','laboratorio comp 2') THEN 'CH-111'
        WHEN LOWER(TRIM(lugar_espacio)) IN ('ch-aud','auditorio') THEN 'CH-200'
        WHEN LOWER(TRIM(lugar_espacio)) IN ('ch-108','108','sala 108') THEN 'CH-213'
        ELSE lugar_espacio
    END
    WHERE LOWER(TRIM(lugar_espacio)) IN (
        'ch-la1','laboratorio comp 1','laboratorio 1',
        'ch-la2','laboratorio comp','laboratorio comp 2',
        'ch-aud','auditorio',
        'ch-108','108','sala 108'
    );

    SELECT COUNT(*) INTO v_respaldo FROM Actividades_ubicaciones_salas_backup_20261230;

    SELECT COUNT(*) INTO v_no_actualizados
    FROM Actividades_ubicaciones_salas_backup_20261230 b
    LEFT JOIN Actividades a ON a.id_actividad=b.id_actividad
      AND a.lugar_espacio = CASE
        WHEN LOWER(TRIM(b.lugar_espacio)) IN ('ch-la1','laboratorio comp 1','laboratorio 1') THEN 'CH-110'
        WHEN LOWER(TRIM(b.lugar_espacio)) IN ('ch-la2','laboratorio comp','laboratorio comp 2') THEN 'CH-111'
        WHEN LOWER(TRIM(b.lugar_espacio)) IN ('ch-aud','auditorio') THEN 'CH-200'
        WHEN LOWER(TRIM(b.lugar_espacio)) IN ('ch-108','108','sala 108') THEN 'CH-213'
      END
    WHERE a.id_actividad IS NULL;

    IF v_no_actualizados <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Validación fallida: algunas actividades no quedaron con el nuevo código de sala.';
    END IF;

    COMMIT;
END$$
CALL normalizar_ubicaciones_actividades_20261230()$$
DROP PROCEDURE normalizar_ubicaciones_actividades_20261230$$
DELIMITER ;

SELECT lugar_espacio, COUNT(*) AS actividades
FROM Actividades
WHERE lugar_espacio IN ('CH-110','CH-111','CH-200','CH-213')
GROUP BY lugar_espacio
ORDER BY lugar_espacio;

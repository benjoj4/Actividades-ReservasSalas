const fs = require('fs');
const path = require('path');

const dataPath = path.join(__dirname, 'public', 'data', 'salas.json');
const backupPath = `${dataPath}.backup-codigos-20261228`;
const tempPath = `${dataPath}.tmp`;
const codeMap = new Map([
  ['CH-LA1', 'CH-110'],
  ['CH-LA2', 'CH-111'],
  ['CH-AUD', 'CH-200'],
  ['CH-108', 'CH-213']
]);

if (fs.existsSync(backupPath)) {
  throw new Error(`El respaldo ya existe; no se sobrescribirá: ${backupPath}`);
}

const original = fs.readFileSync(dataPath, 'utf8');
const data = JSON.parse(original);
if (!Array.isArray(data.rooms) || !Array.isArray(data.reservations)) {
  throw new Error('El JSON no tiene las colecciones rooms y reservations esperadas.');
}

fs.copyFileSync(dataPath, backupPath, fs.constants.COPYFILE_EXCL);
let updatedReservations = 0;
for (const room of data.rooms) {
  const newCode = codeMap.get(room.code);
  if (!newCode) continue;
  room.code = newCode;
  if (room.name === `Sala ${[...codeMap].find(([, target]) => target === newCode)?.[0]}`) {
    room.name = `Sala ${newCode}`;
  }
}

for (const reservation of data.reservations) {
  const newCode = codeMap.get(reservation.room);
  if (!newCode) continue;
  reservation.room = newCode;
  updatedReservations++;
}

const targetCodes = [...codeMap.values()];
const roomCounts = targetCodes.map(code => data.rooms.filter(room => room.code === code).length);
const staleRooms = data.rooms.filter(room => codeMap.has(room.code));
const staleReservations = data.reservations.filter(reservation => codeMap.has(reservation.room));
if (roomCounts.some(count => count !== 1) || staleRooms.length || staleReservations.length) {
  throw new Error('La validación falló; el archivo original quedó intacto y hay respaldo para revisión.');
}

data.generatedAt = new Date().toISOString();
fs.writeFileSync(tempPath, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx' });
fs.renameSync(tempPath, dataPath);
console.log(`Snapshot actualizado: 4 códigos de sala; ${updatedReservations} reservas remapeadas.`);
console.log(`Respaldo original: ${path.relative(__dirname, backupPath)}`);

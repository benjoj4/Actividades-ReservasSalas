const XLSX = require('xlsx');
const fs = require('fs');

const excelPath = 'RESERVA_SALAS_IT_CHILLAN_2026.xlsx';
const wb = XLSX.readFile(excelPath);

const monthMap = {
  ENERO: 1, FEBRERO: 2, MARZO: 3, ABRIL: 4, MAYO: 5, JUNIO: 6,
  JULIO: 7, AGOSTO: 8, SEPTIEMBRE: 9, OCTUBRE: 10, NOVIEMBRE: 11,
  NOVIEM: 11, DICIEMBRE: 12
};

const roomCodeMap = new Map([
  ['CH-LA1', 'CH-110'], ['CH-LA2', 'CH-111'],
  ['CH-AUD', 'CH-200'], ['CH-108', 'CH-213']
]);

function normalizeRoomCode(value) {
  const code = String(value || '').trim().toUpperCase();
  return roomCodeMap.get(code) || code;
}

function excelTime(value) {
  if (typeof value !== 'number') return String(value || '').trim();
  const totalMinutes = Math.round(value * 24 * 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function parseDate(text) {
  const normalized = String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
  let match = normalized.match(/(?:LUNES|MARTES|MIERCOLES|JUEVES|VIERNES|SABADO|DOMINGO)?\s*(\d{1,2})\s*(?:DE|D\s*E)?\s*([A-Z]+)?/);
  if (!match) return null;
  const day = Number(match[1]);
  const monthText = (match[2] || '').replace(/[^A-Z]/g, '');
  const month = monthMap[monthText];
  if (!day || !month) return null;
  return `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const listaRows = XLSX.utils.sheet_to_json(wb.Sheets.Lista, { defval: null, header: 1 }).slice(1);
const rooms = [...new Set(listaRows.map(r => normalizeRoomCode(r[0])).filter(Boolean))].map(code => ({
  code,
  name: `Sala ${code}`,
  building: 'Sede Chillán',
  capacity: code === 'CH-200' ? 140 : ['CH-110', 'CH-111'].includes(code) ? 32 : 45,
  status: 'AVAILABLE'
}));

const reservationRows = XLSX.utils.sheet_to_json(wb.Sheets['Reservas 2026'], { defval: null, header: 1 }).slice(1);
const reservations = [];
let imported = 0;
let skipped = 0;

reservationRows.forEach((row, index) => {
  if (!row || (!row[0] && !row[1] && !row[6])) return;
  const date = parseDate(row[1]);
  const start = excelTime(row[3]);
  const end = excelTime(row[4]);
  const room = normalizeRoomCode(row[0]);
  const title = String(row[6] || '').trim();
  if (!date || !room || !title || !start.includes(':') || !end.includes(':')) {
    skipped++;
    return;
  }

  const excelStatus = String(row[5] || '').toUpperCase();
  const status = excelStatus.includes('CURSO') ? 'PROGRESS' : 'PAST';
  reservations.push({
    id: `SOL-${1001 + index}`,
    date,
    start,
    end,
    room,
    title,
    type: 'Evento / Reunión',
    status,
    requester: String(row[8] || row[7] || 'No informado').trim(),
    unit: 'Sede Chillán',
    capacity: rooms.find(r => r.code === room)?.capacity || 45,
    equipment: 'Estándar',
    notes: String(row[9] || '').trim() || 'Importado desde Excel.',
    own: false,
    history: [`Importado desde Excel · ${String(row[7] || 'Sistema').trim()}`]
  });
  imported++;
});

const output = { generatedAt: new Date().toISOString(), rooms, reservations };
fs.writeFileSync('public/data/salas.json', JSON.stringify(output, null, 2));
console.log(`Importación preparada: ${imported} reservas, ${skipped} filas omitidas, ${rooms.length} salas.`);

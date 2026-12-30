(() => {
  const container = document.getElementById('shared-room-reservations');
  if (!container) return;

  const statusLabels = {
    APPROVED: 'Aprobada', PROGRESS: 'En curso', PENDING: 'En revisión',
    CONFLICT: 'Conflicto', REJECTED: 'Rechazada', PAST: 'Pasada'
  };

  function formatDate(value) {
    const [year, month, day] = String(value).slice(0, 10).split('-').map(Number);
    if (!year || !month || !day) return String(value || 'Fecha sin definir');
    return new Date(year, month - 1, day).toLocaleDateString('es-CL', {
      weekday: 'short', day: 'numeric', month: 'short', year: 'numeric'
    });
  }

  function render(reservations) {
    container.replaceChildren();
    if (!reservations.length) {
      const empty = document.createElement('p');
      empty.textContent = 'No hay reservas registradas.';
      container.append(empty);
      return;
    }

    reservations.sort((a, b) => `${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`));
    reservations.forEach(reservation => {
      const item = document.createElement('article');
      item.className = 'shared-room-reservation';
      const title = document.createElement('strong');
      title.textContent = reservation.title || 'Reserva sin título';
      const detail = document.createElement('span');
      detail.textContent = `${formatDate(reservation.date)} · ${reservation.start}–${reservation.end} · ${reservation.roomName || reservation.room}`;
      const status = document.createElement('small');
      status.textContent = statusLabels[reservation.status] || reservation.status || 'Estado desconocido';
      item.append(title, detail, status);
      container.append(item);
    });
  }

  async function refresh() {
    try {
      const response = await fetch('/api/salas/datos', { cache: 'no-store' });
      if (!response.ok) throw new Error('No se pudieron cargar las reservas compartidas.');
      const data = await response.json();
      const reservations = data.reservations || [];
      render(reservations);
      window.dispatchEvent(new CustomEvent('shared-reservations-updated', { detail: reservations }));
      const requestedActivity = new URLSearchParams(window.location.search).get('activity');
      if (requestedActivity) {
        const activityCard = document.querySelector(`.activity-card[data-id="${CSS.escape(requestedActivity)}"]`);
        if (activityCard) activityCard.click();
      }
    } catch (error) {
      container.textContent = error.message;
    }
  }

  refresh();
  window.setInterval(refresh, 10000);
})();

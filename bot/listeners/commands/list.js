import { buildHeaders, fetchWithTimeout, officeNames, resolveOffice } from '../../lib/desks.js';

// Normalize floor labels so "1" and "Floor 1" land in the same group.
const floorKey = (value) =>
  String(value ?? '')
    .trim()
    .replace(/^floor\s+/i, '')
    .toLowerCase();

const floorLabel = (key) => {
  if (!key) {
    return 'Unknown floor';
  }

  const label = `${key[0].toUpperCase()}${key.slice(1)}`;

  return /^\d+$/.test(key) ? `Floor ${label}` : label;
};

const compareFloors = (left, right) => {
  const leftNumber = Number(left);
  const rightNumber = Number(right);

  if (left && right && Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) {
    return leftNumber - rightNumber;
  }

  return left.localeCompare(right);
};

const listGetApi = async ({ ack, respond, command, logger }) => {
  await ack();

  try {
    const apiUrl = process.env.NEXT_PUBLIC_BACKEND_URL;

    if (!apiUrl) {
      throw new Error('Missing NEXT_PUBLIC_BACKEND_URL');
    }

    const office = resolveOffice(command?.text);

    if (!office) {
      await respond({
        response_type: 'ephemeral',
        text: `Pick an office: ${Object.values(officeNames)
          .map((name) => `/list ${name}`)
          .join(' or ')}`,
      });
      return;
    }

    const date = new Date().toISOString().split('T')[0];
    const headers = buildHeaders();

    const availabilityResponse = await fetchWithTimeout(`${apiUrl}/desks/availability?date=${date}`, { headers });

    if (!availabilityResponse.ok) {
      throw new Error(`Availability API error: ${availabilityResponse.status}`);
    }

    const mapResponse = await fetchWithTimeout(`${apiUrl}/desks/map?office=${office}&date=${date}`, { headers });

    if (!mapResponse.ok) {
      throw new Error(`Desk map API error: ${mapResponse.status}`);
    }

    const availabilityData = await availabilityResponse.json();
    const mapData = await mapResponse.json();
    // Group reserved/permanent desks from the selected office by floor.
    const desksById = new Map((mapData.desks || []).map((desk) => [String(desk.id), desk]));
    const byFloor = new Map();

    for (const desk of availabilityData.desks || []) {
      if (desk.status !== 'reserved' && !desk.isPermanentAssignment) {
        continue;
      }

      const details = desksById.get(String(desk.id));

      if (!details) {
        continue;
      }

      const key = floorKey(details.floor);
      const names = byFloor.get(key) || [];
      names.push(desk.reservedBy || 'Unknown user');
      byFloor.set(key, names);
    }

    // Render floors in numeric/natural order and names alphabetically (PL).
    const sections = [...byFloor.entries()]
      .sort(([left], [right]) => compareFloors(left, right))
      .map(
        ([key, names]) =>
          `${floorLabel(key)}\n${[...names].sort((left, right) => left.localeCompare(right, 'pl')).join(', ')}`,
      );
    const header = `${date} , ${officeNames[office]}`;

    await respond({
      response_type: 'ephemeral',
      text: sections.length > 0 ? `${header}\n\n${sections.join('\n\n')}` : `${header}\n`,
    });
  } catch (error) {
    logger.error(':no_entry_sign: Error fetching desk reservations:', error);

    await respond({
      response_type: 'ephemeral',
      text: ':no_entry_sign: Failed to fetch desk availability. Please check the authorization and backend.',
    });
  }
};

export { listGetApi };

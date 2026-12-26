const months = 'january february march april may june july august september october november december'.split(' ');

// Compare fixed-width calendar dates without converting them to the machine's zone.
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function dateRange(start, end) {
  if (!validDate(start) || !validDate(end)) throw new Error('Use valid dates in YYYY-MM-DD format.');
  if (start > end) throw new Error('Start date cannot be after end date.');
  return { includes: date => date >= start && date <= end };
}

function publishedDate(raw, source) {
  if (!raw) return null;
  const text = raw.trim();
  if (source === 'g2') {
    const date = text.slice(0, 10);
    if (!validDate(date)) return null;
    if (text === date) return date;
    return text[10] === 'T' && Number.isFinite(Date.parse(text)) ? date : null;
  }

  const capterra = source === 'capterra';
  const match = capterra
    ? text.match(/\b(\d{1,2})\s+([a-z]+)\s+(\d{4})\b/i)
    : text.match(/^([a-z]+)\s+(\d{1,2}),\s+(\d{4})$/i);
  if (!match) return null;
  const day = match[capterra ? 1 : 2];
  const month = months.indexOf(match[capterra ? 2 : 1].toLowerCase()) + 1;
  const date = [match[3], String(month).padStart(2, '0'), day.padStart(2, '0')].join('-');
  return validDate(date) ? date : null;
}

module.exports = { dateRange, publishedDate, validDate };

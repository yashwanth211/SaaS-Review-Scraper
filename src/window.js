const { dateRange } = require('./dates');

const OVERLAP_DAYS = 7;

function shiftDay(day, count) {
  const value = new Date(day + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
}

function planWindow(options, checkpoint, today) {
  const mode = options.mode ?? 'full';
  let startDate = options.start_date;
  let endDate = options.end_date;
  if (mode === 'incremental') {
    if (startDate !== undefined || endDate !== undefined) {
      throw new Error('Omit date flags in incremental mode.');
    }
    if (!checkpoint) {
      throw new Error('No checkpoint. Run --mode full with --start_date and --end_date first.');
    }
    startDate = shiftDay(checkpoint, -OVERLAP_DAYS);
    endDate = today;
  } else if (mode !== 'full') {
    throw new Error('Choose --mode full or --mode incremental.');
  }
  const range = dateRange(startDate, endDate);
  return { mode, startDate, endDate, range };
}

// Only a contiguous, completed window can extend the previous coverage.
function nextCheckpoint(previous, report) {
  const today = report.startedAt.slice(0, 10);
  const end = report.endDate < today ? report.endDate : today;
  if (report.startDate > end) return previous;
  if (previous && (end <= previous || report.startDate > shiftDay(previous, 1))) return previous;
  return end;
}

module.exports = { planWindow, nextCheckpoint };

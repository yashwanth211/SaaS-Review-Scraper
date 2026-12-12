const fs = require('node:fs');
const path = require('node:path');

function writeJson(filename, value) {
  fs.writeFileSync(filename, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
}

function saveRun(directory, report, reviews) {
  fs.mkdirSync(directory, { recursive: true });
  const product = report.product.replace(/[^a-z0-9_-]/gi, '_').slice(0, 80);
  const day = report.startedAt.slice(0, 10).replaceAll('-', '');
  const base = path.join(directory, [product, report.source, day, report.runId].join('_'));
  const reportPath = base + '.report.json';
  const dataPath = reviews === null ? null : base + '.json';
  if (dataPath) writeJson(dataPath, reviews);
  writeJson(reportPath, report);
  return { dataPath, reportPath };
}

module.exports = { saveRun };

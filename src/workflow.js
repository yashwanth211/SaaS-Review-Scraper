const { readAnalytics } = require('./analytics');
const { importReviews } = require('./import');
const { run } = require('./run');
const { loadSources } = require('./source-config');

function launchChromium() {
  const { chromium } = require('playwright');
  return chromium.launch({ headless: true });
}

async function refreshAnalytics({ product, source, configPath }, {
  launch = launchChromium, now = () => new Date(), ...dependencies
} = {}) {
  const today = now().toISOString().slice(0, 10);
  const entries = loadSources({ configPath, product, source, today });
  const sourceResults = [];
  const analyticsSources = [];
  let completed = 0;

  for (const entry of entries) {
    const { source, kind } = entry;
    try {
      const result = kind === 'file'
        ? importReviews({ company: product, source, import: entry.file }, { ...dependencies, now })
        : await run({ company: entry.target, source, start_date: entry.startDate }, {
          ...dependencies, now, launch, autoWindow: true
        });
      const { exitCode, report, reportPath, dataPath } = result;
      sourceResults.push({ source, kind, status: report.status, report, reportPath, dataPath });
      if (exitCode === 0) completed++;
      if (exitCode === 0 || (report.valid > 0 && dataPath)) analyticsSources.push(source);
    } catch (error) {
      sourceResults.push({ source, kind, status: 'FAILED', error: error.message });
    }
  }

  const status = completed === entries.length ? 'SUCCESS' : analyticsSources.length ? 'PARTIAL_SUCCESS' : 'FAILED';
  const analytics = analyticsSources.length
    ? readAnalytics({ product, source }, { ...dependencies, sources: analyticsSources })
    : null;
  return { exitCode: status === 'SUCCESS' ? 0 : 1, message: JSON.stringify({
    product, status, sourceResults, analyticsSources, analytics
  }) };
}

module.exports = { refreshAnalytics };

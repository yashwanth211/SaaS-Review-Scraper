#!/usr/bin/env node
const { parseArgs } = require('node:util');
const { readAnalytics } = require('./analytics');
const { productKey } = require('./identity');
const { importReviews } = require('./import');
const { reprocess } = require('./reprocess');
const { run } = require('./run');
const strategies = {
  g2: require('./scrapers/g2'),
  capterra: require('./scrapers/capterra'),
  trustradius: require('./scrapers/trustradius')
};

function launch() {
  const { chromium } = require('playwright-extra');
  const stealth = require('puppeteer-extra-plugin-stealth')();
  chromium.use(stealth);
  return chromium.launch({ headless: false });
}

const usage = `Usage: node src/index.js --company <name or URL> --source <g2|capterra|trustradius>
  --mode full          Supply --start_date and --end_date (YYYY-MM-DD). Default mode.
  --mode incremental   Resume from a successful full load. Omit both dates.
  --import <file.csv|file.json>  Import offline. Supply company and source. Omit mode and dates.
  --reprocess <id> --correction <file.json>  Correct one quarantined review offline.
  --analytics [--company <name or URL>] [--source <g2|capterra|trustradius>]
                       Print offline analytics as JSON. Both filters are optional.
  --require-rating     Quarantine missing ratings.
  --min-description-length <n>  Require at least n characters (default 1).
  -c, -s, -e           Short forms of --company, --start_date and --end_date.
  -V, --version        Print version.
  -h, --help           Show this help.`;

async function execute(args, dependencies = {}) {
  const { values } = parseArgs({
    args,
    options: {
      company: { type: 'string', short: 'c' },
      source: { type: 'string' },
      analytics: { type: 'boolean' },
      import: { type: 'string' },
      reprocess: { type: 'string' },
      correction: { type: 'string' },
      'require-rating': { type: 'boolean' },
      'min-description-length': { type: 'string' },
      mode: { type: 'string' },
      start_date: { type: 'string', short: 's' },
      end_date: { type: 'string', short: 'e' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'V' }
    }
  });
  if (values.help) return { exitCode: 0, message: usage };
  if (values.version) return { exitCode: 0, message: require('../package.json').version };
  if (values.analytics) {
    if (Object.keys(values).some(key => !['analytics', 'company', 'source'].includes(key))) {
      throw new Error('Use --analytics with only optional --company and --source filters.');
    }
    for (const field of ['company', 'source']) {
      if (values[field] !== undefined && !values[field].trim()) throw new Error('Empty --' + field + ' filter');
    }
    const product = values.company === undefined ? null : productKey(values.company);
    const source = values.source?.trim().toLowerCase() ?? null;
    if (source !== null && !Object.hasOwn(strategies, source)) throw new Error('Unsupported source: ' + source);
    const result = readAnalytics({ product, source }, dependencies);
    return { exitCode: 0, message: JSON.stringify(result) };
  }
  if (values.import !== undefined &&
      ['mode', 'start_date', 'end_date', 'reprocess', 'correction'].some(key => values[key] !== undefined)) {
    throw new Error('Use --import without --mode, date options, --reprocess, or --correction.');
  }
  if (values.reprocess !== undefined || values.correction !== undefined) {
    if (Object.keys(values).some(key => !['reprocess', 'correction'].includes(key))) {
      throw new Error('Use --reprocess and --correction without scraping options.');
    }
    return reprocess(values, dependencies);
  }
  for (const field of ['company', 'source']) {
    if (!values[field]?.trim()) throw new Error('Missing --' + field);
  }
  if (values.import !== undefined) {
    const source = values.source.toLowerCase();
    if (!Object.hasOwn(strategies, source)) throw new Error('Unsupported source: ' + source);
    return importReviews({ ...values, source }, dependencies);
  }
  return run(values, { strategies, launch, ...dependencies });
}

if (require.main === module) {
  execute(process.argv.slice(2))
    .then(({ report, exitCode, dataPath, reportPath, message }) => {
      process.exitCode = exitCode;
      if (message) return console.log(message);
      console.log(JSON.stringify(report));
      if (dataPath) console.log('Data saved to', dataPath);
      console.log('Report saved to', reportPath);
    })
    .catch(error => {
      console.error('Error:', error.message);
      process.exitCode = 1;
    });
}

module.exports = { execute };

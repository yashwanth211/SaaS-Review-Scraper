const { readFileSync } = require('node:fs');
const path = require('node:path');
const { validDate } = require('./dates');
const { productKey } = require('./identity');

const webHosts = {
  capterra: ['capterra.com', 'www.capterra.com', 'capterra.in', 'www.capterra.in'],
  g2: [],
  trustradius: ['trustradius.com', 'www.trustradius.com']
};

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateWebTarget(source, target, product) {
  const url = typeof target === 'string' ? URL.parse(target) : null;
  if (!url || url.protocol !== 'https:' || url.username || url.password || !webHosts[source].includes(url.host)) {
    throw new Error(`${source} requires an HTTPS target on an official ${source} host without credentials.`);
  }
  if (url.pathname === '/' || productKey(url.pathname) !== product) {
    throw new Error(`${source} target product must match the company ${product}.`);
  }
  return url.href;
}

function loadSources({ configPath = 'review-sources.json', product, source, today }) {
  const filename = path.resolve(configPath);
  let config;
  try {
    config = JSON.parse(readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`Unable to read source config ${filename}. ${error.message}`, { cause: error });
  }
  if (!isRecord(config?.companies)) throw new Error('Source config must contain a companies object.');
  const entries = Object.hasOwn(config.companies, product) ? config.companies[product] : null;
  if (!Array.isArray(entries) || !entries.length) throw new Error(`No sources configured for ${product}.`);

  const seen = new Set();
  const validated = entries.map(entry => {
    if (!isRecord(entry) || typeof entry.source !== 'string' || !Object.hasOwn(webHosts, entry.source)) {
      throw new Error(`Unsupported source entry for ${product}.`);
    }
    const { source, kind } = entry;
    if (seen.has(source)) throw new Error(`Duplicate ${source} source for ${product}.`);
    seen.add(source);
    if (entry.authorized !== true) throw new Error(`${source} for ${product} requires authorized: true.`);

    if (kind === 'file') {
      if (typeof entry.file !== 'string' || !entry.file.trim()) {
        throw new Error(`${source} requires a file path.`);
      }
      return { source, kind, file: path.resolve(path.dirname(filename), entry.file) };
    }
    if (kind === 'web') {
      if (!webHosts[source].length) throw new Error(`${source} web refresh is disabled. Use an authorized file.`);
      const target = validateWebTarget(source, entry.target, product);
      const { startDate } = entry;
      if (typeof startDate !== 'string' || !validDate(startDate) || startDate > today) {
        throw new Error(`${source} startDate must be a valid YYYY-MM-DD date through today (UTC).`);
      }
      return { source, kind, target, startDate };
    }
    throw new Error(`${source} requires kind file or web.`);
  });

  if (source === null) return validated;
  const selected = validated.find(entry => entry.source === source);
  if (!selected) throw new Error(`Source ${source} is not configured for ${product}.`);
  return [selected];
}

module.exports = { loadSources };

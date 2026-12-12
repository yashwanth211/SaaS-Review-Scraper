#!/usr/bin/env node
const { Command } = require('commander');
const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
const { run } = require('./run');

const scrapeG2 = require('./scrapers/g2');
const scrapeCapterra = require('./scrapers/capterra');
const scrapeTrustRadius = require('./scrapers/trustradius');

chromium.use(stealth);

const program = new Command();

program
  .name('pulse-scraper')
  .description('SaaS review scraper')
  .version('1.0.0')
  .requiredOption('-c, --company <name>', 'Company name or Full URL')
  .requiredOption('-s, --start_date <date>', 'Start date (YYYY-MM-DD)')
  .requiredOption('-e, --end_date <date>', 'End date (YYYY-MM-DD)')
  .requiredOption('--source <source>', 'Source (g2, capterra, trustradius)')
  .parse(process.argv);

const options = program.opts();

const strategies = {
  g2: scrapeG2,
  capterra: scrapeCapterra,
  trustradius: scrapeTrustRadius
};

run(options, { strategies, launch: () => chromium.launch({ headless: false }) })
  .then(({ report, exitCode, dataPath, reportPath }) => {
    process.exitCode = exitCode;
    console.log(JSON.stringify(report));
    if (dataPath) console.log('Data saved to', dataPath);
    console.log('Report saved to', reportPath);
  })
  .catch(error => {
    console.error('Error:', error.message);
    process.exitCode = 1;
  });

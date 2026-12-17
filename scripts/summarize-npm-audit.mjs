import { readFileSync } from 'node:fs';

const file = process.argv[2] || 'npm-audit.json';
let report;
try {
  report = JSON.parse(readFileSync(file, 'utf8'));
} catch (error) {
  console.error('Could not parse npm audit report:', error.message);
  process.exit(0);
}

const summary = report.metadata?.vulnerabilities || {};
console.log('NPM AUDIT SUMMARY:', JSON.stringify(summary));
for (const [name, item] of Object.entries(report.vulnerabilities || {})) {
  const advisories = (item.via || [])
    .filter((entry) => typeof entry === 'object')
    .map((entry) => entry.title || entry.url || 'advisory');
  console.log([
    String(item.severity || 'unknown').toUpperCase(),
    name,
    `direct=${Boolean(item.isDirect)}`,
    `range=${item.range || 'unknown'}`,
    `fix=${JSON.stringify(item.fixAvailable ?? false)}`,
    `advisories=${advisories.join(' | ') || 'transitive dependency'}`,
  ].join(' | '));
}

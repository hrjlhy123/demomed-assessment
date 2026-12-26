import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { createClient } from './api.js';
import { buildAlerts } from './scoring.js';

const usage = `Usage: node src/cli.js [--submit]
  Default    Print the three alert lists as JSON. No attempt is used.
  --submit   Preview the lists and ask before using one submission attempt.
Set DEMOMED_API_KEY in your environment or in a local .env file.`;

async function confirmSubmission() {
  const input = createInterface({ input: process.stdin, output: process.stderr });
  console.error('This POST can use one of three attempts. Type submit to send these lists, or press Enter to cancel.');
  for await (const line of input) return line.trim() === 'submit';
  return false;
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') return console.log(usage);
  if (args.length > 1 || (args.length && args[0] !== '--submit')) throw new Error(usage);
  if (existsSync('.env')) process.loadEnvFile();
  const client = createClient(process.env.DEMOMED_API_KEY, {
    onRetry({ page, reason, delay }) {
      console.error(`Page ${page}: ${reason}. Retrying in ${(delay / 1000).toFixed(1)}s.`);
    },
  });
  const patients = await client.getPatients();
  if (!patients.length) throw new Error('No patients received. Nothing to submit.');

  const alerts = buildAlerts(patients);
  const preview = JSON.stringify(alerts, null, 2);
  console.error(`${patients.length} patients | ${alerts.high_risk_patients.length} high risk | ` +
    `${alerts.fever_patients.length} fever | ${alerts.data_quality_issues.length} data quality issues`);
  if (!args.length) return console.log(preview);

  console.error(preview);
  if (!await confirmSubmission()) {
    console.error('Cancelled. No submission was sent.');
    process.exitCode = 1;
    return;
  }
  const receipt = await client.submit(alerts);
  console.log(JSON.stringify(receipt, null, 2));
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

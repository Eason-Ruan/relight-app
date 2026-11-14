import {runMaintenance} from './maintenance';

runMaintenance(process.argv.slice(2)).then(report => {
  if (report) console.info(JSON.stringify({status: 'ok', ...report}));
}).catch(error => {
  // No SQL content, credentials, project body or stack in operator output.
  console.error(JSON.stringify({status: 'failed', message: error instanceof Error ? error.message : 'Maintenance failed.'}));
  process.exitCode = 1;
});

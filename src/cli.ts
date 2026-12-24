#!/usr/bin/env node
import { main } from './main.js';

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error: Error) => {
  console.error(`Could not test: ${error.message}`);
  process.exit(2); // without waiting for what is still running
});

import fastify from 'fastify';
import fs from 'fs';
import * as process from 'process';
import dotenv from 'dotenv';
import { blue, bold } from 'colorette';

dotenv.config();

let options = {};

if (process.env.SSL_CERTIFICATE && process.env.SSL_KEY) {
  try {
    options = {
      https: {
        key: fs.readFileSync(process.env.SSL_KEY),
        cert: fs.readFileSync(process.env.SSL_CERTIFICATE),
      },
    };

    console.info(bold(blue('**Running server in https mode**')));
  } catch (e) {
    console.error('Error reading SSL certificate/key files:', e);
    process.exit(1); // Exit the process if SSL files are not accessible
  }
}
// `routerOptions: {}` is required, not cosmetic. FastifyAdapter.sanitizeUrl()
// reads `instance.initialConfig.routerOptions.ignoreDuplicateSlashes` on every
// request that passes through middleware, and fastify only populates
// `initialConfig.routerOptions` when the option is supplied at construction.
// The adapter passes it whenever it builds the instance itself, but this app
// hands it a pre-built one — without this, every /api route answers 500 with
// "Cannot read properties of undefined (reading 'ignoreDuplicateSlashes')".
export const fastifyInstance = fastify({ ...options, routerOptions: {} });

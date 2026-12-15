#!/usr/bin/env node
import process from 'node:process';
import {cpus, availableParallelism } from 'node:os';
import cluster from 'node:cluster';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { resolve } from './dirname.js';
import { MAJORS } from '@axona/protocol';

const logicalCores = availableParallelism();
function splitSpace(arg) { // Handle space- or comma-delimited strings
  return arg.flatMap((item) => String(item).split(/[\s,]/));
}

const argv = yargs(hideBin(process.argv))
      .usage(`Start an http server for Alert and with nPortals nodes to connect through. Model description "${cpus()[0].model}", ${logicalCores} logical cores.`)
      .env('CIVIL')
      .option('regions', {
	type: 'string', array: true, coerce: splitSpace,
	default: process.env.REGIONS_ARRAY || [],
	description: "If non-empty, place perRegionCount in each of the enumerated regions UNLESS the region is folded in to a specified region."
      })
      .option('perRegionCount', {
	type: 'number',
	default: 3,
	description: "If regions or regionsStart is used, specifies how many portals should be in each region."
      })
      .option('regionsStart', {
	type: 'string',
	default: '',
	description: "If non-empty, place each of the nPortals in successive regions (excluding folded or excludedRegionFromSeries) starting with the specified HEX region. Ignored if regions is specified."
      })
      .option('excludedRegions', {
	type: 'string', array: true, coerce: splitSpace,
	default: [],
	description: "If regionsStart is used, the ordered list of regions to occupy is the list of canonical regions less these, specified in HEX. Ignored if regions is specified."
      })
      .option('nPortals', {
	alias: 'p',
	type: 'number',
	default: Math.max(2, logicalCores - 1),
	description: "The number of steady nodes that handle initial connections. Ignored if regions is specified."
      })
      .option('bridgeUrl', {
	type: 'string',
	default: process.env.BRIDGE_URL || 'wss://bridge.civildefense.io',
	description: "The base URL of the portal server through which to bootstrap."
      })
      .option('detachedNetwork', {
	type: 'boolean',
	default: process.env.BRIDGE_DIRECTORY === 'off',
	description: "If true, then the first host node created will be created with no connection to any other node than the bridge."
      })
      .option('port', {
	type: 'number',
	default: 3000,
	description: "Port for the server to listen on."
      })
      // .option('announce', {
      // 	type: 'boolean',
      // 	default: false,
      // 	description: "Announce our availability on the DHT, so that other nodes can enter through us if their original portal goes down."
      // })
      .option('spacing', {
	type: 'number',
	default: 3,
	description: "Minimum seconds to add between each portal on startup and shutdown."
      })
      .option('info', {
	alias: 'i',
	type: 'boolean',
	default: true,
	description: "Run with info logging."
      })
      .option('verbose', {
	alias: 'v',
	type: 'boolean',
	default: false,
	description: "Run with verbose logging."
      })
      .strict()
      .parse();

const log = argv.info && ((...rest) => console.log(new Date(), ...rest));
const debug = argv.verbose && ((...rest) => console.log(new Date(), ...rest));
function delay(ms = argv.spacing * 1e3) { return new Promise(resolve => setTimeout(resolve, ms)); }
const allNonFoldedRegions = Object.keys(MAJORS); // As decimal string.
const hex2regionCodeString = hex => parseInt(hex, 16).toString();   // Convert hex region string to a decimal string.
const excluded = argv.excludedRegions.map(hex2regionCodeString);    // Explicitly execluded by user, as decimal strings.
const validRegions = allNonFoldedRegions.filter(r => !excluded.includes(r)); // As decimal strings.
let regions, nPortals;
if (argv.regions.length) { // Drop perRegionsCount into each of the enumerated regions (if region is valid and not excluded).
  regions = argv.regions.map(hex2regionCodeString).filter(r => validRegions.includes(r)); // As decimal strings.
  nPortals = regions.length * argv.perRegionCount;
} else if (argv.regionsStart) { // Drop perRegionsCount into each non-folded
  nPortals = argv.nPortals;
  const nRegions = Math.ceil(nPortals / argv.perRegionCount);
  const startIndex = validRegions.indexOf(hex2regionCodeString(argv.regionsStart));
  regions = validRegions.slice(startIndex, startIndex + nRegions);
} else { // All in current location
  nPortals = argv.nPortals;
  regions = null; // Use location
}

if (cluster.isPrimary) { // Parent process with portal webserver through which clienta can bootstrap
  const http = await import('node:http');
  const express = (await import('express')).default;
  const logger = (await import('morgan')).default;
  const { configureWebsocket } = await import('./websocket.js');
  const settledTitle = 'yz.social';

  process.title = `${settledTitle}-starting`;
  const app = express();
  app.use(logger(':date[iso] :status :method :url :res[content-length] - :response-time ms'));
  const server = http.createServer(app);
  await configureWebsocket(server);

  // if (argv.announce) { // The default is to not announce.
  //   let announce = null;
  //   // Different portals can be set up in different ways, with no easy place to look to know our domain name.
  //   // So here we wait until someone connects to the server, and make note of the request host.
  //   app.use((req, res, next) => {
  //     if (!announce && req.hostname !== 'localhost') {
  // 	const host = req.headers["x-forwarded-host"] || req.headers.host; // Including port, if specified
  // 	announce = `node ${resolve('announce.js')} --portalURL https://${host}/kdht`;
  // 	console.log(announce);
  // 	exec(announce);
  // 	setInterval(() => exec(announce), 12 * 60 * 60e3); // Every 12 hours that we are running.
  //     }
  //     next();
  //   });
  // }

  // We must allow expressWs to bach the internals of app before
  // pulling in routes/index.js. Thus a dynamic import is used so that
  // we can control when routes/index.js is processed.
  // expressWs(app);
  // const Yz = await import('./routes/index.js');

  app.use(express.json());

  // The canonical paths within the domain are /app/* and /about/*.
  // Explicit references to either should work, regardless of domain.
  // Here we arrange for app.<domain> and <domain> to rewrite to the above if/as needed.
  // This could also be done with the vhost npm package, or with a front end.
  app.use((req, res, next) => {
    if (!req.url.startsWith('/app') && !req.url.startsWith('/about')) {
      if (req.hostname.startsWith('app.')) req.url = '/app' + req.url;
      else req.url = '/about' + req.url;
    }
    next();
  });

  app.use('/about', express.static(resolve('../about'), {
    maxAge: '1d',
    etag: true,
    immutable: true
  }));
  app.use('/app/images', express.static(resolve('../app/images'), {
    maxAge: '1d',
    etag: true,
    immutable: true
  }));
  app.use('/app', express.static(resolve('../app'), {
    extensions: ['js'] // Some dependencies refer to .js files as relative pathnames, with the .js missing.
  }));

  server.listen(argv.port);
  log(`Listening on ${argv.port} and starting ${nPortals} nodes on ${logicalCores} ${cpus()[0].model} logical cores.`);
  for (let i = 0; i < nPortals; i++) {
    const worker = cluster.fork();
    function checkReady(tag) {
      worker.tag = tag;
      const readyCount = Object.values(cluster.workers).reduce((count, worker) => worker.tag ? count + 1 : count, 0);
      if (readyCount < nPortals) return;
      process.title = `${settledTitle}-running`;
      log(process.title);
    }
    worker.on('message', checkReady);
    await delay(); // Number chosen to give an unspikey rise in packets/s.
  }
  async function shutdown(signal) { // Leave the network politely.
    const seconds = (1 + nPortals) * argv.spacing;
    log(process.title, 'shutting down', nPortals, 'nodes on', signal);
    // On SIGINT, the subprocesses will receive SIGINT and shut down politely.
    // ON SIGTERM, they will not.
    if (signal === 'SIGINT') await delay(seconds * 1e3);
    log(process.title, 'done');
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} else {
  process.title = 'axona-starting';
  const { P2PWebNetwork, location, geoCellCenter } = await import('../index.js');
  let region = null;
  if (regions) {
    // This version creates all the perRegionCound hosts in the first region, then the next region, etc.
    // const workerOffset = Math.floor((cluster.worker.id - 1) / argv.perRegionCount);
    // const index = workerOffset % regions.length;
    // This version creates the hosts breadth-first: one in each region, then the second in region, etc.
    // Why doesn't this work as well?
    const index = (cluster.worker.id - 1) % regions.length;

    region = parseInt(regions[index]);
    //console.log({worker: cluster.worker.id, workerOffset, index, region});
  }
  const network = await P2PWebNetwork.create({
    location: region ? geoCellCenter(parseInt(region)) : location,
    bridgeUrl: argv.bridgeUrl,
    infoLogger: log,
    debugLogger: debug,
    allowBridgeOnly: (cluster.worker.id === 1) && argv.detachedNetwork
  });
  process.title = 'axona-' + network.nodeIdentity.id;
  process.send(network.nodeIdentity.id);
  let update = argv.verbose && setInterval(() => {
    network.debug(network.peer.health());
  }, 30e3);
  process.on('SIGINT', async (signal) => { // Leave the network politely.
    const id = cluster.worker.id;
    const seconds = id * argv.spacing;
    clearInterval(update);
    //log(process.title, 'Shutdown for', signal, 'in', seconds, 'seconds.');
    const health = network.peer.health();
    const inRegionTags = network.inRegionConnections();
    network.info(`Node ${id} has ${inRegionTags.length} connections in region.`);
    network.info(network.ice(inRegionTags));
    await delay(seconds * 1e3);
    await network.disconnect();
    process.exit(0);
  });
  await network.host();
}

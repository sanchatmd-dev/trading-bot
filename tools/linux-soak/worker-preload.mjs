// The one stand-in of the soak. It replaces one constant in memory and nothing else.
//
// The research worker of the release accepts PROFILE jobs for one accepted script only: the property
// supportedSourceHash of QuantProfileService holds the hash of that script, and no setting changes it. The soak
// uses a synthetic script, so the worker is started with `node --import` of this file, which makes the property
// return the hash of the synthetic script. The product files on disk are not changed.

import {realpathSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const hash=process.env.LINUX_SOAK_SOURCE_HASH;
if(!/^[a-f0-9]{64}$/.test(hash??''))throw Error('LINUX_SOAK_SOURCE_HASH must be 64 hex characters');
// The real path, so that this is the same module instance that the worker imports.
const file=path.join(realpathSync(process.env.LINUX_SOAK_RELEASE),'src','postgres','quant-profile.js');
const {QuantProfileService}=await import(pathToFileURL(file).href);
// The constructor assigns the accepted hash; the empty setter takes that assignment and keeps nothing.
Object.defineProperty(QuantProfileService.prototype,'supportedSourceHash',
  {get:()=>hash,set(){},configurable:false});

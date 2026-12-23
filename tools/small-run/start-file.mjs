// The start file of the research evaluator: a small shell script that the worker settings name as the Python
// program (QUANT_RESEARCH_PYTHON). Design: docs/design/small-research-run/linux-rehearsal.md, section 5.
// Nothing here is a permission.
//
// The release starts that program as <program> -m robot_quant.research_chunk, with the two release folders in
// PYTHONPATH (src/quant-research/process-supervisor.js). The unit does not get the settings of the worker, so
// the file adds the package folder and switches off the writing of cache files. It accepts no other call and
// takes no path and no code setting from outside. The same function writes the file for the rehearsal and for the server.
import {createHash} from 'node:crypto';
import path from 'node:path';

export const START_FILE_MODE=0o500;
export const START_FILE_MODULE='robot_quant.research_chunk';
const PLAIN=/^[A-Za-z0-9._/-]+$/;

const invalid=()=>{throw Object.assign(new Error('SMALL_RUN_START_FILE_INVALID'),{code:'SMALL_RUN_START_FILE_INVALID'});};
// An absolute path in its normal form. The characters allow no quote, space or shell sign.
const plain=value=>typeof value==='string'&&value.startsWith('/')&&value!=='/'&&PLAIN.test(value)&&
 !value.includes('..')&&!value.endsWith('/')&&path.posix.normalize(value)===value;

/** The text of the start file and its SHA-256. cachePrefix is an existing folder of Python cache files, or null. */
export function buildStartFile({release,interpreter,packages,cachePrefix=null}={}){
 for(const value of [release,interpreter,packages,...(cachePrefix===null?[]:[cachePrefix])])
  if(!plain(value))invalid();
 const releasePath=release+'/quant_lab/src:'+release;
 const lines=['#!/bin/sh',
  "[ \"$#\" -eq 2 ] && [ \"$1\" = '-m' ] && [ \"$2\" = '"+START_FILE_MODULE+"' ] || exit 64",
  "[ \"${PYTHONPATH:-}\" = '"+releasePath+"' ] || exit 64",
  'unset PYTHONHOME PYTHONSTARTUP PYTHONPYCACHEPREFIX PYTHONOPTIMIZE PYTHONINSPECT PYTHONWARNINGS',
  "export PYTHONPATH='"+releasePath+':'+packages+"'",
  'export PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1',
  ...(cachePrefix===null?[]:["export PYTHONPYCACHEPREFIX='"+cachePrefix+"'"]),
  "exec '"+interpreter+"' -m "+START_FILE_MODULE];
 const text=lines.join('\n')+'\n';
 return {text,sha256:createHash('sha256').update(text).digest('hex')};
}

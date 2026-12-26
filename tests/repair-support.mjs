import {note} from './study-support.mjs';
import {failure} from './iteration-support.mjs';

export const corrected={...failure,correctedOutput:'River\nnoon'};
export function guard(example='other',opts={}){
  const record=note(opts.version,{input:'When for '+example+'?',example,...opts});
  const check=record.spans.at(-1).output.checks[0];
  check.label='Check response';
  check.rule=opts.reject?{kind:'avoid',value:'River'}:{kind:'retain',value:'noon'};
  return record;
}

export interface Line {
  kind:'same'|'insert'|'delete'|'change';
  left?:string;right?:string;old?:number;next?:number;
}

export function lineDiff(left:string,right:string) {
  const split=(s:string)=>s===''?[]:s.replaceAll('\r\n','\n').split('\n');
  const a=split(left),b=split(right),rows:Line[]=[];
  let i=0,j=0;
  function equal(){
    rows.push({kind:'same',left:a[i],right:b[j],old:i+1,next:j+1});i++;j++;
  }
  function change(endA:number,endB:number){
    while(i<endA||j<endB){
      const row:Line={kind:i===endA?'insert':j===endB?'delete':'change'};
      if(i<endA){row.left=a[i];row.old=++i;}
      if(j<endB){row.right=b[j];row.next=++j;}
      rows.push(row);
    }
  }
  while(i<a.length&&j<b.length&&a[i]===b[j])equal();
  let endA=a.length,endB=b.length;
  while(endA>i&&endB>j&&a[endA-1]===b[endB-1]){endA--;endB--;}
  // Exact line LCS for ordinary outputs. Bound quadratic work on hostile or very long payloads.
  const width=endB-j+1,height=endA-i+1;
  const coarse=width*height>1_500_000;
  if (!coarse && width>1 && height>1) {
    const startA=i,startB=j;
    const table=new Uint32Array(width*height);
    const at=(x:number,y:number)=>(x-startA)*width+y-startB;
    for(let x=endA-1;x>=startA;x--)for(let y=endB-1;y>=startB;y--)
      table[at(x,y)]=a[x]===b[y]?1+table[at(x+1,y+1)]:Math.max(table[at(x+1,y)],table[at(x,y+1)]);
    let x=i,y=j;
    while(x<endA&&y<endB){
      if(a[x]===b[y]){change(x,y);equal();x++;y++;}
      else if(table[at(x+1,y)]>=table[at(x,y+1)])x++;
      else y++;
    }
  }
  change(endA,endB);
  while(i<a.length)equal();
  return {rows,coarse};
}

export function collapse(rows:Line[],context=2) {
  const blocks:(Line|{skip:Line[];start:number})[]=[];
  let i=0;
  while(i<rows.length){
    if(rows[i].kind!=='same'){blocks.push(rows[i++]);continue;}
    const start=i;
    while(i<rows.length&&rows[i].kind==='same')i++;
    const hiddenFrom=start+(start===0?0:context),hiddenTo=i-(i===rows.length?0:context);
    if(hiddenTo-hiddenFrom<=2)blocks.push(...rows.slice(start,i));
    else {
      blocks.push(...rows.slice(start,hiddenFrom),{skip:rows.slice(hiddenFrom,hiddenTo),start:hiddenFrom},...rows.slice(hiddenTo,i));
    }
  }
  return blocks;
}

import React from 'react';
import {useDocxEditor} from '@docx-editor.dev/react';

// Render the document's live values in the reserved drawing box. No changes to
// the underlying OOXML, workbook, selection or pagination.
export function ColumnPreview({element}) {
  const editor = useDocxEditor();
  if (!editor) return null;
  const drawingNodeId = element.nodeId;
  const options = editor.query({type:'chartFormat',drawingNodeId});
  if (!options.ok || options.format.type !== 'columnClustered') return null;
  const read = editor.query({type:'chartData',drawingNodeId});
  if (!read.ok) return null;
  const {categories,series} = read.data;
  const {format} = options;
  if (!categories.length || !series.length || categories.length*series.length > 2000) return null;
  const values = series.flatMap(s=>s.values).filter(Number.isFinite);
  if (!values.length) return null;
  const min = Math.min(0,...values), max = Math.max(0,...values);
  const step = 10**Math.floor(Math.log10((max-min||1)/4));
  const tick = [1,2,5,10].map(n=>n*step).find(n=>n*5 >= (max-min||1));
  if (!tick || !Number.isFinite(tick)) return null;
  const lo=Math.floor(min/tick), hi=Math.ceil(max/tick)||Number(min===0);
  const width=600, height=Math.max(130,Math.min(600,width*(element.bounds?.height||200)/(element.bounds?.width||600)));
  const top=format.title?32:12, bottom=height-26;
  const y=value=>bottom-(value/tick-lo)/(hi-lo)*(bottom-top);
  const group=535/categories.length, bar=group*0.54/series.length;
  const colors=['#315f91','#cc7539','#448177','#695a99','#a44054'];
  const labelStep=Math.max(1,Math.ceil(55/group));
  return <svg role="img" aria-label={format.title||series.map(s=>s.name).join('、')}
    width="100%" height="100%" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none"
    style={{display:'block',background:'white',font:'12px sans-serif',color:'#222',pointerEvents:'none'}}>
    {format.title && <text x="300" y="19" fontSize="15" textAnchor="middle">{format.title}</text>}
    {Array.from({length:hi-lo+1},(_,i)=>{
      const v=(i+lo)*tick;
      return <g key={i}>
        {(format.gridlines || !v) && <line x1="48" x2="583" y1={y(v)} y2={y(v)} stroke="#d7dee5"/>}
        {format.axes && <text x="42" y={y(v)+4} textAnchor="end">{Number(v.toPrecision(6))}</text>}
      </g>;
    })}
    {categories.map(({label},i)=>{
      const center=48+(i+.5)*group;
      return <g key={i}>
        {format.axes && i%labelStep===0 && <text x={center} y={height-7} textAnchor="middle">{Array.from(label).slice(0,Math.max(3,Math.floor(group/13))).join('')}</text>}
        {series.map(({name,values},j)=>{
          const value=values[i], color=format.colors[j]?.color;
          if (!Number.isFinite(value)) return null;
          const x=center+bar*(j-series.length/2);
          return <g key={j}>
            <rect x={x} y={Math.min(y(0),y(value))} width={bar} height={Math.abs(y(0)-y(value))}
              fill={typeof color==='string' && /^#[0-9a-f]{6}$/i.test(color)?color:colors[j%colors.length]}>
              <title>{name} · {label} · {value}</title>
            </rect>
            {format.dataLabels && <text x={x+bar/2} y={y(value)+(value<0?12:-3)} textAnchor="middle">{value}</text>}
          </g>;
        })}
      </g>;
    })}
  </svg>;
}
